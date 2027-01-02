import { randomUUID } from "node:crypto";
import { FOUND_NAMES, kindAllowed, type ChannelKind, type ChannelRecord, type ChannelsAllowed, type Json } from "../../../domain/channel-model";
import type { JsonValue } from "../../../domain/persistence-model";
import type { PersonActor } from "../../ports/actor";
import type { ChannelPorts, ChannelUnitOfWork } from "../../ports/channels";
import type { Clock } from "../../ports/clock";
import { AuthenticationError } from "../../ports/identity";
import { channelSecretPlace, type SecretBox } from "../../ports/secret-box";
import { authorize } from "../authorization";
import { channelAllowed, channelSetup, missingSecrets, parseChannelInput } from "./channel-config";
import { ChannelError } from "./channel-error";

/** What only the process knows that the service runs in. */
export interface ServerRules {
  /** The operator set this kind with environment variables. They win, so nobody can redirect or silence it from the browser. */
  sets(kind: ChannelKind): boolean;
  /** Whether this server may send to an address that somebody typed. */
  mayCall(url: string): boolean;
}

const NAME: Readonly<Record<ChannelKind, string>> = { slack: "Slack", teams: "Teams", email: "Email", webhook: "The webhook" };
const same = (one: JsonValue | undefined, other: JsonValue | undefined) => JSON.stringify(one ?? null) === JSON.stringify(other ?? null);
/** For the audit trail. The path of a webhook is often a key of its own, so only the server is named. */
const recorded = (name: string, value: JsonValue | undefined): JsonValue => name === "url" && typeof value === "string" ? new URL(value).origin : value ?? null;
const changedMeanwhile = () => new ChannelError("Somebody else changed this channel meanwhile. Nothing was saved. Load the present settings and try again.", 409);

/**
 * What administrators do with a channel. Every method checks the role itself, and every change is an audit fact. It names the settings with their
 * old and new values, and a secret only by its name.
 */
export class ChannelSettings {
  constructor(private readonly work: ChannelUnitOfWork, private readonly secrets: SecretBox, private readonly allowed: ChannelsAllowed, private readonly server: ServerRules,
    private readonly clock: Clock = { now: () => new Date() }) {}

  /**
   * Saves what was typed, and turns the channel on: a webhook at once, every other kind after a worker has checked it. While a secret was never
   * entered it stays `off`. `version` is the one that the form was opened with, null if the channel was never saved.
   */
  async save(actor: PersonActor, kind: ChannelKind, input: { config: unknown; secret?: unknown; version: number | null }): Promise<ChannelRecord> {
    this.requireOpen(actor, kind);
    const typed = parseChannelInput(kind, input, this.allowed);
    if (kind === "webhook" && !this.server.mayCall(String(typed.config.url))) throw mayNotSend();
    return this.change(actor, kind, async ({ channels, audit }, stored, administrator) => {
      if ((stored?.version ?? null) !== input.version) throw changedMeanwhile();
      if (stored?.state === "closing") throw stillClosing();
      const before = stored?.config ?? {}, found = Object.fromEntries(Object.entries(before).filter(([name]) => FOUND_NAMES[kind].includes(name)));
      const config: Json = { ...found, ...typed.config };
      const differs = [...new Set([...Object.keys(before), ...Object.keys(config)])].filter((name) => !same(before[name], config[name]));
      const { secretAgain, heardAgain } = channelSetup(kind);
      // A stored secret is never sent to another place than the one it was typed for.
      const moved = secretAgain.some((name) => differs.includes(name));
      const kept = stored?.secret && !moved ? await this.open(stored) : {};
      const secret: Json = { ...kept, ...typed.secret }, missing = missingSecrets(kind, config, secret);
      // Before the setup is finished a channel may be saved without them. One that works is never stopped by an unfinished change.
      if (missing.length && (!kept || (moved && stored?.secret) || (stored && stored.state !== "off"))) {
        const why = !kept ? "The stored one cannot be opened. Type it again." : moved ? "Type it again. A stored one is never sent to another place." : "Enter it too.";
        throw new ChannelError(missing.map((name) => `${name}: ${why}`).join("; "), 400);
      }
      const replaced = Object.keys(typed.secret).filter((name) => !same(typed.secret[name], kept?.[name]));
      const id = stored?.id ?? randomUUID(), now = this.clock.now();
      const state = missing.length ? "off" : kind === "webhook" ? "on" : "checking";
      const saved = await channels.save({ id, organizationId: actor.organizationId, kind, state, config,
        secret: !replaced.length && !moved ? stored?.secret ?? null : Object.keys(secret).length ? await this.secrets.seal(channelSecretPlace({ organizationId: actor.organizationId, id }), secret) : null,
        // The way in has to prove itself again after such a change.
        heardAt: replaced.length || heardAgain.some((name) => differs.includes(name)) ? null : stored?.heardAt ?? null,
        problem: null, checkedAt: null, checkAt: state === "checking" ? now : null, failures: 0, listeningSince: null, listenerUntil: null, stateSince: now, createdAt: stored?.createdAt ?? now, updatedAt: now,
        version: stored?.version ?? 0 });
      if (!saved) throw changedMeanwhile();
      const changes = Object.fromEntries(differs.map((name) => [name, { from: recorded(name, before[name]), to: recorded(name, config[name]) }]));
      await audit.append(actor.organizationId, administrator, { action: "channel.saved", targetId: id, data: { channel: kind, ...(differs.length ? { changes } : {}), ...(replaced.length ? { secrets: replaced } : {}),
        ...(state !== "off" && (!stored || stored.state === "off") ? { turnedOn: true } : {}) } });
      return saved;
    });
  }

  /**
   * Asks a worker to look at once. A channel that works goes on working meanwhile, so no press is refused because somebody wanted to be sure. One
   * that was turned off is turned on again.
   */
  async check(actor: PersonActor, kind: ChannelKind): Promise<void> {
    this.requireOpen(actor, kind);
    await this.change(actor, kind, async ({ channels, audit }, stored, administrator) => {
      if (!stored || !Object.keys(stored.config).length) throw new ChannelError("Set it up first.", 409);
      if (!channelAllowed(this.allowed, stored)) throw notAllowed(kind);
      if (kind === "webhook" && !this.server.mayCall(String(stored.config.url))) throw mayNotSend();
      if (stored.state === "closing") throw stillClosing();
      const now = this.clock.now(), webhook = kind === "webhook";
      if (stored.state !== "off") {
        if (!webhook) await channels.setState(stored, [stored.state], stored.state === "broken" ? "checking" : stored.state, { checkAt: now }, now);
        return;
      }
      const secret = await this.open(stored);
      if (!secret) throw new ChannelError("The stored secret cannot be opened. Type it again.", 409);
      if (missingSecrets(kind, stored.config, secret).length) throw new ChannelError("Finish the setup first: a secret is missing.", 409);
      await channels.save({ ...stored, state: webhook ? "on" : "checking", problem: null, failures: 0, checkedAt: null, checkAt: webhook ? null : now, updatedAt: now });
      await audit.append(actor.organizationId, administrator, { action: "channel.saved", targetId: stored.id, data: { channel: kind, turnedOn: true } });
    });
  }

  /**
   * `closing`, and a worker ends it, because cards that are out have to lose their buttons. At once `off`: a webhook, which has no cards, and a channel
   * that the operator does not allow any more, because no worker may write to its platform.
   */
  async turnOff(actor: PersonActor, kind: ChannelKind): Promise<void> {
    await this.change(actor, kind, async ({ channels, audit }, stored, administrator) => {
      if (!stored || stored.state === "off") return;
      const now = this.clock.now(), webhook = kind === "webhook", nobodyEndsIt = !webhook && !channelAllowed(this.allowed, stored);
      if (stored.state === "closing") { if (nobodyEndsIt) await channels.endClosing(stored, now); return; }
      const saved = await channels.save({ ...stored, state: webhook ? "off" : "closing", checkAt: webhook ? null : now, updatedAt: now });
      if (!saved) throw changedMeanwhile();
      if (!webhook) await channels.withdraw(stored.id, now);
      if (nobodyEndsIt) await channels.endClosing(saved, now);
      await audit.append(actor.organizationId, administrator, { action: "channel.turned_off", targetId: stored.id, data: { channel: kind } });
    });
  }

  /** Removes the settings, the secrets and every link. Also for a channel that is not allowed any more, so that no secret has to stay. */
  async forget(actor: PersonActor, kind: ChannelKind): Promise<void> {
    await this.change(actor, kind, async ({ channels, audit }, stored, administrator) => {
      if (!stored || (stored.state === "off" && !Object.keys(stored.config).length)) return;
      const links = await channels.forget(stored.id, this.clock.now());
      if (links === undefined) throw new ChannelError("Turn it off first.", 409);
      await audit.append(actor.organizationId, administrator, { action: "channel.forgotten", targetId: stored.id, data: { channel: kind, links } });
    });
  }

  /** The secret of a stored channel, undefined when it cannot be opened. */
  private async open(channel: ChannelRecord): Promise<Json | undefined> {
    return channel.secret ? this.secrets.open(channelSecretPlace(channel), channel.secret).then((secret) => secret as Json, () => undefined) : {};
  }
  private requireOpen(actor: PersonActor, kind: ChannelKind) {
    authorize(actor, "administer");
    if (!this.server.sets(kind) && !kindAllowed(this.allowed, kind)) throw notAllowed(kind);
  }
  /** One change by an administrator, with the channels of the organization locked. The role is read after the lock: somebody may have taken it away a moment ago. */
  private async change<T>(actor: PersonActor, kind: ChannelKind, work: (ports: ChannelPorts, stored: ChannelRecord | undefined, administrator: PersonActor) => Promise<T>): Promise<T> {
    authorize(actor, "administer");
    if (this.server.sets(kind)) throw new ChannelError(`${NAME[kind]} is set by environment variables on the server. It can only be changed there.`, 409);
    return this.work.run(async (ports) => {
      const stored = await ports.channels.lockChannel(actor.organizationId, kind);
      const administrator = await ports.person(actor.organizationId, actor.membershipId, actor.surface);
      if (administrator?.userId !== actor.userId) throw new AuthenticationError();
      authorize(administrator, "administer");
      return work(ports, stored, administrator);
    });
  }
}
const notAllowed = (kind: ChannelKind) => new ChannelError(`${NAME[kind]} is not allowed on this installation. The operator names it in A2A_CHANNELS.`, 409);
const mayNotSend = () => new ChannelError("url: This server may not send there. The operator has to add the address to A2A_ALLOWED_AGENT_ORIGINS, and in production it has to start with https://.", 400);
const stillClosing = () => new ChannelError("It is still being turned off. Wait until it is off, ten minutes at most.", 409);
