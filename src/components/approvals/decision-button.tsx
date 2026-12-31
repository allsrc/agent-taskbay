import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A button that keeps the focus while what it started is on the way, so a person at the keyboard does not start from the top. */
export function DecisionButton({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button focusableWhenDisabled className={cn("aria-disabled:pointer-events-none aria-disabled:opacity-50", typeof className === "string" && className)} {...props} />;
}
