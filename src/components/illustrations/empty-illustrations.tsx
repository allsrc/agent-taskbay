import { cn } from "@/lib/utils"

/*
 * Fine-line empty-state illustrations. One stroke weight, one brand colour, no fills beyond a soft tint,
 * so they read as part of the interface rather than as clip art. They are decorative: always aria-hidden.
 */

type Props = { className?: string }

function Frame({ className, children }: Props & { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 160 112"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={cn("h-24 w-auto text-brand-text", className)}
    >
      {children}
    </svg>
  )
}

const tint = "fill-brand-soft stroke-none"

/** A tray with a check: nothing waiting on the person. */
export function InboxClearIllustration({ className }: Props) {
  return (
    <Frame className={className}>
      <ellipse cx="80" cy="96" rx="52" ry="6" className={tint} />
      <path d="M36 62 L50 30 H110 L124 62" />
      <path d="M36 62 V86 a4 4 0 0 0 4 4 H120 a4 4 0 0 0 4 -4 V62" />
      <path d="M36 62 H62 a4 4 0 0 1 4 4 a14 6 0 0 0 28 0 a4 4 0 0 1 4 -4 H124" />
      <circle cx="80" cy="42" r="11" className="stroke-signal" />
      <path d="M75 42 l3.5 3.5 l7 -7" className="stroke-signal" />
      <path d="M22 26 l4 4 M26 26 l-4 4 M136 18 v6 M133 21 h6" className="opacity-60" />
    </Frame>
  )
}

/** Two cards joined by a dashed line: connect an agent. */
export function AgentsIllustration({ className }: Props) {
  return (
    <Frame className={className}>
      <ellipse cx="80" cy="98" rx="56" ry="6" className={tint} />
      <rect x="18" y="34" width="46" height="52" rx="6" />
      <circle cx="41" cy="52" r="8" />
      <path d="M30 70 h22 M30 77 h14" />
      <rect x="96" y="22" width="46" height="52" rx="6" />
      <path d="M108 38 l6 6 l-6 6 M118 50 h12" />
      <path d="M107 62 h22" />
      <path d="M64 58 C78 58 82 48 96 48" strokeDasharray="3 4" />
      <circle cx="80" cy="53" r="3" className="fill-brand stroke-none" />
    </Frame>
  )
}

/** A checklist sheet with a speech bubble: start work. */
export function TasksIllustration({ className }: Props) {
  return (
    <Frame className={className}>
      <ellipse cx="80" cy="98" rx="50" ry="6" className={tint} />
      <rect x="42" y="16" width="62" height="76" rx="6" />
      <path d="M52 34 l3 3 l6 -6 M68 34 h26" />
      <path d="M52 52 l3 3 l6 -6 M68 52 h22" />
      <rect x="52" y="66" width="9" height="9" rx="2" />
      <path d="M68 71 h18" />
      <path d="M100 58 h30 a6 6 0 0 1 6 6 v14 a6 6 0 0 1 -6 6 h-18 l-8 7 v-7 h-4 a6 6 0 0 1 -6 -6 v-14 a6 6 0 0 1 6 -6 z" className="fill-background" />
      <path d="M108 69 h20 M108 75 h12" />
    </Frame>
  )
}

/** A signpost with a question mark: a page or item that is not here. */
export function NotFoundIllustration({ className }: Props) {
  return (
    <Frame className={className}>
      <ellipse cx="80" cy="98" rx="46" ry="6" className={tint} />
      <path d="M80 26 V96" />
      <path d="M56 30 H104 l10 9 l-10 9 H56 z" className="fill-background" />
      <path d="M104 56 H56 l-10 9 l10 9 H104 z" className="fill-background" />
      <path d="M74 36 a6 6 0 1 1 8 5.6 c-1.6 .7 -2 1.6 -2 3" />
      <circle cx="80" cy="47.5" r=".6" className="fill-current" />
      <path d="M62 65 h30" className="opacity-60" />
    </Frame>
  )
}
