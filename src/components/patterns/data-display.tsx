import { CheckIcon } from "lucide-react"
import { cn } from "@/lib/utils"

import type { Tone } from "@/shared/tone"

import { toneText } from "./status"

/* ------------------------------------------------------------------ */
/* Callout                                                             */
/* ------------------------------------------------------------------ */

const calloutTone: Record<Tone, string> = {
  brand: "border-brand/30 bg-brand-soft",
  success: "border-success/30 bg-success/[0.06]",
  warning: "border-warning/35 bg-warning/[0.07]",
  danger: "border-danger/30 bg-danger/[0.06]",
  info: "border-info/30 bg-info/[0.06]",
  neutral: "bg-sunken",
}

/** Inline contextual message inside content. */
export function Callout({
  tone = "info",
  icon: Icon,
  title,
  children,
  action,
  className,
}: {
  tone?: Tone
  icon?: React.ComponentType<{ className?: string }>
  title?: React.ReactNode
  children?: React.ReactNode
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div
      role={tone === "danger" || tone === "warning" ? "alert" : "status"}
      className={cn("flex gap-3 rounded-lg border p-3.5 text-sm", calloutTone[tone], className)}
    >
      {Icon && <Icon className={cn("mt-0.5 size-4 shrink-0", toneText[tone])} />}
      <div className="min-w-0 flex-1 space-y-1">
        {title && <div className="font-medium">{title}</div>}
        {children && <div className="leading-relaxed text-muted-foreground">{children}</div>}
      </div>
      {action && <div className="shrink-0 self-center">{action}</div>}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Stepper                                                             */
/* ------------------------------------------------------------------ */

export type StepState = "complete" | "current" | "upcoming" | "error"

/** Progress through a multi-step flow (launch, onboarding, guided runs). */
export function Stepper({
  steps,
  orientation = "horizontal",
  className,
}: {
  steps: { title: string; description?: string; state: StepState }[]
  orientation?: "horizontal" | "vertical"
  className?: string
}) {
  const vertical = orientation === "vertical"
  return (
    <ol className={cn(vertical ? "space-y-0" : "flex items-start", className)}>
      {steps.map((step, i) => {
        const last = i === steps.length - 1
        return (
          <li
            key={step.title}
            aria-current={step.state === "current" ? "step" : undefined}
            className={cn("relative", vertical ? "flex gap-3 pb-6 last:pb-0" : "flex flex-1 flex-col items-start gap-2 last:flex-none")}
          >
            <div className={cn("flex items-center", !vertical && "w-full")}>
              <span
                className={cn(
                  "relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full border font-mono text-[11px]",
                  step.state === "complete" && "border-brand bg-brand-strong text-brand-foreground",
                  step.state === "current" && "border-foreground bg-card text-foreground ring-4 ring-foreground/10",
                  step.state === "upcoming" && "bg-card text-muted-foreground",
                  step.state === "error" && "border-danger bg-danger text-white"
                )}
              >
                {step.state === "complete" ? <CheckIcon className="size-3.5" /> : i + 1}
              </span>
              {!last && !vertical && (
                <span className={cn("mx-2 h-px flex-1", step.state === "complete" ? "bg-brand" : "bg-border")} />
              )}
            </div>
            {!last && vertical && (
              <span
                className={cn("absolute top-7 bottom-1 left-3 w-px -translate-x-1/2", step.state === "complete" ? "bg-brand" : "bg-border")}
                aria-hidden="true"
              />
            )}
            <div className={cn("min-w-0", !vertical && "pr-3")}>
              <div className={cn("text-sm font-medium", step.state === "upcoming" && "text-muted-foreground")}>{step.title}</div>
              {step.description && <div className="text-xs text-muted-foreground">{step.description}</div>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
