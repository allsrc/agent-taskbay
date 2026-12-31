"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { InfoCard } from "@/components/a2a/primitives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAgentSetting } from "./use-agent-setting";

/**
 * Lets an administrator give this registration its own name, to tell apart agents whose cards advertise the same name
 * (for example the same agent built with two frameworks). The nickname replaces the card name across the console; nicknames are unique.
 */
export function AgentNicknameCard({ agentId, nickname, cardName, onChanged }: {
  agentId: string;
  nickname?: string;
  /** The name the agent's card advertises; undefined before there is a card. */
  cardName?: string;
  onChanged: () => void | Promise<void>;
}) {
  const [value, setValue] = useState(nickname ?? "");
  const { saving, error, save } = useAgentSetting(agentId, onChanged);

  async function change(next: string) {
    if (!await save({ nickname: next.trim() || null })) return;
    setValue(next.trim());
    toast.success(next.trim() ? "Nickname saved" : "Nickname cleared");
  }

  const dirty = value.trim() !== (nickname ?? "");
  return (
    <InfoCard label="Nickname">
      <p className="text-sm text-muted-foreground">
        {cardName ? <>The agent calls itself <span className="font-medium text-foreground">{cardName}</span>. A nickname replaces that name</> : "A nickname is your own name for this agent, shown"} everywhere
        in the console, so you can tell agents with the same name apart. It must be unique.
      </p>
      <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); if (dirty && !saving) void change(value); }}>
        <Input value={value} onChange={(event) => setValue(event.target.value)} maxLength={100} placeholder="For example: Support (LangGraph)" aria-label="Nickname" disabled={saving} />
        <Button type="submit" disabled={saving || !dirty}>{saving && <Loader2 className="animate-spin" />} Save</Button>
        {nickname && <Button type="button" variant="outline" disabled={saving} onClick={() => void change("")}>Clear</Button>}
      </form>
      {error && <p role="alert" className="text-danger mt-2 text-sm">{error}</p>}
    </InfoCard>
  );
}
