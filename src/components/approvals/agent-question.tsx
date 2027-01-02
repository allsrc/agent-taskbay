import Link from "next/link";
import { TheirText } from "@/components/patterns/their-text";
import { cn } from "@/lib/utils";
import { OTHER_FORM_TEXT } from "@/shared/bar-text";
import type { AgentQuestion as Question } from "@/shared/decision-types";

export const QUESTION_LABEL = "The agent asks now";

/** What a person's proposal will answer when it is approved. Nothing while the agent waits for no answer. */
export function AgentQuestion({ question, taskId, pending = true, mayEdit = false, className }: {
  question?: Question;
  taskId: string;
  /** Somebody can approve the text now. */
  pending?: boolean;
  /** The reader can change it while they do. */
  mayEdit?: boolean;
  className?: string;
}) {
  if (!question?.waiting) return null;
  const { text, form, more, other, otherForm } = question;
  const warning = [other && "The proposal was not written for this question.", other && pending && "Approved as it is, it is not sent.",
    otherForm ? OTHER_FORM_TEXT : other && mayEdit && "Edit it to answer this question, or request changes."].filter(Boolean).join(" ");
  return (
    <div data-testid="agent-question" className={cn("bg-sunken rounded-lg border p-3", className)}>
      <p className="text-muted-foreground text-xs">{QUESTION_LABEL}</p>
      {text && <TheirText className="mt-1 max-h-40 overflow-y-auto text-sm">{text}</TheirText>}
      {form && <p className="own-box mt-1 text-sm break-words">It asks to fill in the form “<bdi>{form}</bdi>”.</p>}
      {(more || (!text && !form)) && (
        <p className="text-muted-foreground mt-1 text-sm">
          {more ? `It ${text || form ? "also " : ""}sent data or a file.` : "Its question has no text."} <Link href={`/tasks/${taskId}`} className="text-brand-text underline underline-offset-2">Look at the task</Link>{more && " before you decide"}.
        </p>
      )}
      {warning && <p className="text-warning mt-2 text-[13px]" data-testid="other-question">{warning}</p>}
    </div>
  );
}
