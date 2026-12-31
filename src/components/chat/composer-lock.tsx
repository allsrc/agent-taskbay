"use client";

import Link from "next/link";
import type { Route } from "next";
import { Lock } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { ComposerLock } from "@/components/chat/composer-state";
import { Button, buttonVariants } from "@/components/ui/button";

/** Takes the place of the message box while nothing can be sent from here: why, and the ways on. */
export function ComposerLocked({ lock, text, replaces, onPropose, onCancelTask, onNewConversation }: {
  lock: ComposerLock;
  /** Said instead of the lock's own text, when the screen knows more. */
  text?: ReactNode;
  /** The message box that this hides. When someone was typing in it, the focus moves here instead of getting lost. */
  replaces: RefObject<HTMLElement | null>;
  onPropose: (taskId: string) => void;
  onCancelTask: (taskId: string) => void;
  /** Left out when this person cannot start one. */
  onNewConversation?: () => void;
}) {
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (replaces.current?.contains(document.activeElement)) box.current?.focus();
  }, [replaces]);
  const { approval, taskId } = lock;
  return (
    <section ref={box} tabIndex={-1} aria-label="Why you cannot send here" data-lock={lock.kind}
      className="focus-visible:ring-ring/50 m-4 flex flex-col gap-3 rounded-xl border bg-card p-3.5 outline-none focus-visible:ring-3 md:mx-6">
      <div className="flex gap-3" role="status">
        <Lock className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1 space-y-0.5 text-sm">
          <p className="font-medium">{lock.title}</p>
          <p className="text-muted-foreground break-words">{text ?? lock.text}</p>
        </div>
      </div>
      {(approval || taskId || onNewConversation) && (
        <div className="flex flex-wrap gap-2 sm:pl-7">
          {approval?.primary && <Link href={`/approvals/${approval.approvalId}` as Route} className={buttonVariants()}>{approval.label}</Link>}
          {taskId && lock.canPropose && <Button onClick={() => onPropose(taskId)}>Propose a reply</Button>}
          {approval && !approval.primary && <Link href={`/approvals/${approval.approvalId}` as Route} className={buttonVariants({ variant: "outline" })}>{approval.label}</Link>}
          {taskId && <Button variant="outline" onClick={() => onCancelTask(taskId)}>Cancel task</Button>}
          {onNewConversation && <Button variant="outline" onClick={onNewConversation}>New conversation</Button>}
        </div>
      )}
    </section>
  );
}
