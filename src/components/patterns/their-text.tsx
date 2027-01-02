import { cn } from "@/lib/utils"

/**
 * A text that an agent or a person wrote, as a paragraph of its own. Each line takes its direction from itself and never from the page:
 * in the wrong one the Hebrew for "[to Dani] pay, [to Yossi] not" reads as the opposite. Marks that pile up on a letter cannot be painted
 * over what stands around it. For a name or a title inside a line of ours, `<bdi>` is enough.
 */
export function TheirText({ as: Tag = "p", className, ...props }: React.HTMLAttributes<HTMLElement> & { as?: "p" | "pre" }) {
  return <Tag dir="auto" className={cn("own-box break-words whitespace-pre-wrap [unicode-bidi:plaintext]", className)} {...props} />
}
