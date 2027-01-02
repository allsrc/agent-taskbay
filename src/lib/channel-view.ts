import type { ChannelKind, ChannelSettingsView } from "@/shared/channel-types";
import { isolate } from "@/shared/isolate";
import type { Tone } from "@/shared/tone";
import { problemText } from "./channel-problems";
import { ago, formatDateTime } from "./format-time";

export const CHANNEL_NAME: Readonly<Record<ChannelKind, string>> = { slack: "Slack", teams: "Teams", email: "Email", webhook: "Webhook" };
/** Who sends the presses back. */
const PLATFORM: Partial<Record<ChannelKind, string>> = { slack: "Slack", teams: "Teams" };

const count = (value: number, one: string, many = `${one}s`) => `${value} ${value === 1 ? one : many}`;
const waiting = (view: ChannelSettingsView) => view.waiting ? ` ${count(view.waiting, "message is", "messages are")} waiting.` : "";
const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
/** The workspace, the mail server or the server of the webhook. */
const place = ({ kind, config }: ChannelSettingsView) => {
  if (kind !== "webhook") return text(config.teamName) ?? text(config.host);
  const url = text(config.url);
  return text(config.host) ?? (url && URL.canParse(url) ? new URL(url).host : undefined);
};

export interface ChannelStateText { tone: Tone; text: string;
  /** What is left to do before it works: nobody started, or somebody did not finish. */
  next?: "Set up" | "Continue" }
/** What state a channel is in, what is wrong and what to do, in plain words. `unattended`: no worker has picked up its work for a minute. */
export function channelState(view: ChannelSettingsView, { unattended = false, now = Date.now() }: { unattended?: boolean; now?: number } = {}): ChannelStateText {
  const { kind, state, problem } = view, platform = PLATFORM[kind], where = place(view);
  const on = (...more: Array<string | false | undefined>): ChannelStateText => ({ tone: "success", text: ["On.", ...more].filter(Boolean).join(" ") });
  if (view.source === "environment") {
    if (state === "on") return { tone: "success", text: `On, set by environment variables. ${where}` };
    return state === "broken" ? { tone: "danger", text: "Environment variables set it up, but they cannot be used. The log of the server says why." } : { tone: "neutral", text: "Environment variables set it up for another organization." };
  }
  if (state === "not_set_up") return { tone: "neutral", text: "Not set up.", next: "Set up" };
  if (!view.allowed && state !== "off") return { tone: "danger", text: `No longer allowed on this installation.${platform && view.openCards ? ` ${count(view.openCards, "card")} in ${platform} still ${view.openCards === 1 ? "shows" : "show"} buttons that do nothing.` : ""}` };
  if (state === "off") return view.hasSecret ? { tone: "neutral", text: "Off." } : { tone: "neutral", text: "Setup not finished.", next: "Continue" };
  if (unattended) return { tone: "danger", text: "No worker has picked this up. Check that one is running, and that A2A_CHANNELS is set for it too." };
  switch (state) {
    case "checking": {
      const since = Date.parse(view.stateSince ?? ""), answered = Date.parse(view.checkedAt ?? "") > since;
      // A worker took it, and after a minute there is no result.
      return answered || now - since > 60_000 ? { tone: "warning", text: `${problemText((answered && problem) || "no_answer", view)} Taskbay tries again every minute.` } : { tone: "info", text: "Checking…" };
    }
    case "waiting": return { tone: "warning", text: `${problemText(problem ?? "no_answer", view)}${waiting(view)}` };
    case "broken": return { tone: "danger", text: `Stopped. ${problem ? problemText(problem, view) : ""}${waiting(view)}` };
    case "closing": return { tone: "info", text: view.waiting ? `Turning off, updating ${count(view.waiting, "card")}.` : "Turning off…" };
  }
  if (problem) return { tone: "success", text: `On again${view.stateSince ? ` since ${formatDateTime(view.stateSince)}` : ""}. The next message shows whether it works.` };
  if (kind === "webhook") return on(where);
  const people = `${where ? `${isolate(where)}, ` : ""}${count(view.linked, "person", "people")} linked.`;
  if (!platform) return on(people);
  if (view.connection && !view.connection.since) return { tone: "warning", text: `On, but not connected to ${platform} right now. Cards arrive, and presses do not.` };
  return view.heardAt ? on(people, `Last heard from ${platform} ${ago(view.heardAt, now)}.`) : { tone: "warning", text: `On, but ${platform} has not reached Taskbay yet. Cards have no buttons.` };
}

/** The names that the forms use for what is stored under these. */
const FIELD: Readonly<Record<string, string>> = { url: "Address", key: "Key", receive: "Way of receiving", botToken: "Bot token", signingSecret: "Signing secret", appToken: "App-level token", tenantId: "Tenant ID", appId: "App ID", clientSecret: "Client secret",
  host: "Mail server", port: "Port", user: "User name", password: "Password", from: "Sender address", fromName: "Sender name", domains: "Allowed domains" };
export const channelField = (name: string, kind?: string) => name === "publicOrigin" ? `Address ${kind === "slack" ? "Slack" : "the platform"} can reach` : FIELD[name] ?? name;
/** A refusal names each field as it is stored: "botToken: This starts with xoxb-." */
export const channelErrorText = (message: string, kind: ChannelKind) => message.replace(/(^|; )(\w+)(?:\.\d+)?: /g, (_all, before: string, name: string) => `${before}${channelField(name, kind)}: `);
