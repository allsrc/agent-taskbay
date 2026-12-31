import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** A way past a long part of the screen, shown only while the keyboard is on it. */
export function SkipLink({ onSkip, className, children }: { onSkip: () => void; className?: string; children: string }) {
  return (
    <button type="button" onClick={onSkip}
      className={cn("sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:top-2 focus-visible:left-2 focus-visible:z-50", className)}>
      <span className={buttonVariants({ size: "sm" })}>{children}</span>
    </button>
  )
}
