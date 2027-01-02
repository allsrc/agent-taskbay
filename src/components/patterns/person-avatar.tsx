import { cn } from "@/lib/utils"

/** The first letters of the first and the last word of a name, else the first two letters of the only one. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const letters = (word: string) => [...word].filter((letter) => /[\p{L}\p{N}]/u.test(letter))
  const first = letters(words[0] ?? ""), last = words.length > 1 ? letters(words[words.length - 1]) : []
  return (last.length ? [first[0], last[0]] : first.slice(0, 2)).join("").toUpperCase()
}

/** A person, beside or instead of their name. `title` is for the place where the name is not shown. */
export function PersonAvatar({ name, title, className }: { name: string; title?: string; className?: string }) {
  return (
    <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-soft font-mono text-xs font-semibold text-brand-text", className)} title={title} aria-hidden={title ? undefined : true}>
      {initials(name)}
    </span>
  )
}
