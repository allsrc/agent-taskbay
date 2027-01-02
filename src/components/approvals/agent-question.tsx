import { TheirText } from "@/components/patterns/their-text";
import { cn } from "@/lib/utils";
import type { AgentQuestion as Question } from "@/shared/decision-types";

export const QUESTION_LABEL = "The agent asks now";

/** What a person's text will answer when it is approved. Nothing while the agent waits for no answer. */
export function AgentQuestion({ question, pending = true, mayEdit = false, className }: {
  question?: Question;
  /** Somebody can approve the text now. */
  pending?: boolean;
  /** The reader can change it while they do. */
  mayEdit?: boolean;
  className?: string;
}) {
  if (!question?.waiting) return null;
  return (
    <div data-testid="agent-question" className={cn("bg-sunken rounded-lg border p-3", className)}>
      <p className="text-muted-foreground text-xs">{QUESTION_LABEL}</p>
      {question.text ? <TheirText className="mt-1 max-h-40 overflow-y-auto text-sm">{question.text}</TheirText> : <p className="text-muted-foreground mt-1 text-sm">Its question has no text. Look at the task.</p>}
      {question.other && (
        <p className="text-warning mt-2 text-[13px]" data-testid="other-question">
          The proposal was not written for this question.{pending && " Approved as it is, it is not sent."}{mayEdit && " Edit it to answer this question, or request changes."}
        </p>
      )}
    </div>
  );
}
