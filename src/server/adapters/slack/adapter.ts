import { z } from "zod";
import { SLACK_SCOPES } from "../../../shared/slack-app";
import { cut, storable } from "../../../shared/storable";
import { InboundRefused, type Changed, type ChannelAdapter, type Failed, type OpenChannel, type Sent } from "../../application/ports/channels";
import type { MessageRef } from "../../domain/channel-model";
import { cardMessage, noticeMessage, shows, type Message } from "./card";
import { LOGIN_REFUSED, slackClient, type Answer, type Call } from "./client";
import { readBody, readPayload, signed } from "./receive";

/** Slack said yes, and not what it promises to say. It may have done what it was asked. */
const UNCLEAR: Failed = { kind: "retry", code: "no_answer", mayHaveArrived: true };
const MAX_LABEL = 200;
const text = z.string().min(1), named = z.string().nullish(), flag = z.unknown().optional();
const LOGIN = z.object({ team_id: text, team: named, user_id: text, bot_id: text });
const BOT = z.object({ bot: z.object({ app_id: text }) });
const PERSON = z.object({ user: z.object({ id: text, team_id: named, deleted: flag, is_bot: flag, is_restricted: flag, is_ultra_restricted: flag, is_stranger: flag,
  name: named, real_name: named, profile: z.object({ real_name: named, display_name: named }).nullish() }) });
const CONVERSATION = z.object({ channel: z.object({ id: text }) });
const POSTED = z.object({ channel: text, ts: text });

/** For a check. Nobody was written to, so whatever Slack does not accept here is about the token or the app, and the next check shows it as well. */
const aboutTheApp = (failed: Failed): Failed => failed.kind === "broken" ? { ...failed, checkShows: true } : failed.kind === "later" || failed.kind === "retry" ? failed : LOGIN_REFUSED;

async function check(call: Call, channel: OpenChannel, signal: AbortSignal): ReturnType<ChannelAdapter["check"]> {
  const login = await call(channel, "auth.test", {}, signal);
  if (login.kind !== "ok") return aboutTheApp(login);
  const { data: who } = LOGIN.safeParse(login.data);
  if (!who) return UNCLEAR;
  // Links and cards belong to the stored workspace.
  if (channel.config.teamId && channel.config.teamId !== who.team_id) return { kind: "broken", code: "other_workspace", checkShows: true };
  const missing = SLACK_SCOPES.filter((scope) => login.scopes && !login.scopes.includes(scope));
  if (missing.length) { console.warn(`[agent-taskbay] The app in Slack lacks the scopes ${missing.join(", ")}.`); return { kind: "broken", code: "permission_missing", checkShows: true }; }
  const bot = await call(channel, "bots.info", { bot: who.bot_id }, signal);
  if (bot.kind !== "ok") return aboutTheApp(bot);
  const { data: app } = BOT.safeParse(bot.data);
  if (!app) return UNCLEAR;
  return { kind: "ok", config: { teamId: who.team_id, teamName: cut(storable(who.team ?? ""), MAX_LABEL), appId: app.bot.app_id, botUserId: who.user_id, extraScopes: (login.scopes ?? []).filter((scope) => !SLACK_SCOPES.includes(scope)) } };
}

async function locate(call: Call, channel: OpenChannel, who: string, signal: AbortSignal): ReturnType<ChannelAdapter["locate"]> {
  const typed = who.trim(), found = typed.includes("@") ? await call(channel, "users.lookupByEmail", { email: typed }, signal) : await call(channel, "users.info", { user: typed }, signal);
  if (found.kind !== "ok") return found;
  const user = PERSON.safeParse(found.data).data?.user;
  if (!user) return UNCLEAR;
  if (user.deleted) return { kind: "unreachable", code: "person_gone" };
  // A press of somebody whose own workspace is another one would be refused, so they cannot be linked either.
  if (user.is_bot || user.is_restricted || user.is_ultra_restricted || user.is_stranger || !user.team_id || user.team_id !== channel.config.teamId) return { kind: "unreachable", code: "not_a_member" };
  const opened = await call(channel, "conversations.open", { users: user.id }, signal);
  if (opened.kind !== "ok") return opened;
  const { data: conversation } = CONVERSATION.safeParse(opened.data);
  if (!conversation) return UNCLEAR;
  const label = [user.profile?.real_name, user.real_name, user.profile?.display_name, user.name].find((name) => name?.trim()) ?? user.id;
  return { kind: "located", externalId: user.id, address: { conversation: conversation.channel.id }, label: cut(storable(label.trim()), MAX_LABEL) };
}

/** Slack over HTTPS. `testOrigin` stands in for Slack in tests. */
export function slackAdapter(testOrigin: string | null = null): ChannelAdapter {
  const call = slackClient(testOrigin ?? "https://slack.com");
  const post = async (channel: OpenChannel, conversation: string, message: Message, signal: AbortSignal): Promise<Sent> => {
    const answer = await call(channel, "chat.postMessage", { channel: conversation, ...message, parse: "none", unfurl_links: false, unfurl_media: false }, signal);
    return answer.kind === "ok" ? sent(answer) : answer;
  };
  const sent = ({ data }: Answer): Sent => { const { data: posted } = POSTED.safeParse(data); return posted ? { kind: "sent", message: { conversation: posted.channel, message: posted.ts } } : UNCLEAR; };
  const update = async (channel: OpenChannel, ref: MessageRef, message: Message, signal: AbortSignal): Promise<Changed> => {
    // Both the line and the blocks: what is left out stays as it was, and so would the buttons.
    const answer = await call(channel, "chat.update", { channel: ref.conversation, ts: ref.message, ...message, parse: "none" }, signal);
    if (answer.kind === "ok") return { kind: "sent", message: ref };
    // Whatever became of the conversation or the person, this message cannot be reached any more. Only a new one tells where they are now.
    return answer.kind === "moved" || answer.kind === "unreachable" ? { kind: "refused", code: "message_gone" } : answer;
  };
  return {
    kind: "slack", noticesPerMessage: 1,
    // Several hundred new messages and 50 changes a minute.
    pace: { postMs: 250, updateMs: 1300 },
    check: (channel, signal) => check(call, channel, signal),
    locate: (channel, who, signal) => locate(call, channel, who, signal),
    notify: (channel, { conversation }, [notice], signal) => post(channel, conversation, noticeMessage(notice!), signal),
    chat: {
      shows,
      post: (channel, { conversation }, card, signal) => post(channel, conversation, cardMessage(card), signal),
      update: (channel, ref, card, signal) => update(channel, ref, cardMessage(card), signal),
      async receive(channel, request, now) {
        if (!signed(request, channel.secret.signingSecret, now)) throw new InboundRefused(401);
        return readPayload(channel.config, readBody(request.body));
      },
      // An empty answer is all that Slack expects. Anything else could be read as a result.
      acknowledge: () => ({ status: 200, body: null }),
    },
  };
}
