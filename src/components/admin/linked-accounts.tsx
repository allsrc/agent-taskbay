"use client";

import { useState } from "react";
import { useConfirm } from "@/components/patterns/confirm-dialog";
import { Button } from "@/components/ui/button";
import type { SecurityView } from "@/lib/admin-access";
import { apiFetch } from "@/lib/api-fetch";
import { failureFromError } from "@/lib/command-failure";
import type { ChannelKind } from "@/shared/channel-types";
import { useAdminData } from "./admin-data";

const NAME: Readonly<Record<ChannelKind, string>> = { slack: "Slack", teams: "Teams", email: "Email", webhook: "Webhook" };

/** The accounts outside Taskbay that one person linked. An administrator can end a link. Only its person can make one. */
export function LinkedAccounts({ links, person }: { links: SecurityView["links"]; person: string }) {
  const { reload } = useAdminData();
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const remove = async ({ id, channel }: SecurityView["links"][number]) => {
    if (!await confirm({ title: <>Remove the link of <bdi>{person}</bdi> to {NAME[channel]}?</>, description: "They get nothing more there, and can link it again themselves.", confirmLabel: "Remove", destructive: true })) return;
    setBusy(true);
    setRefused(await apiFetch(`/api/notifications/links/${id}`, { method: "DELETE" }).then(() => "", (cause: unknown) => failureFromError(cause, "Could not remove the link.").message));
    // After a refusal too: the reason is often that the link ended already.
    await reload(); setBusy(false);
  };
  return (
    <>
      {dialog}
      <ul className="min-w-0 space-y-1">
        {links.map((link) => (
          <li key={link.id} className="flex flex-wrap items-center gap-x-4">
            <span className="min-w-0 break-words">{NAME[link.channel]}: <bdi>{link.label}</bdi></span>
            <Button variant="ghost" size="xs" className="-ml-2" disabled={busy} aria-label={`Remove the link of ${person} to ${NAME[link.channel]}`} onClick={() => void remove(link)}>Remove</Button>
          </li>
        ))}
      </ul>
      {refused && <p role="alert" className="text-danger">{refused}</p>}
    </>
  );
}
