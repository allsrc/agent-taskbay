"use client"

import { cn } from "@/lib/utils"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { useIsDesktop } from "@/hooks/use-media-query"

/** What scrolls between the title and the buttons. */
const BODY = "grid min-h-0 auto-rows-max grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto px-4"

/**
 * One overlay API, two native presentations:
 * a centred dialog on desktop and a swipeable bottom sheet on phones. In both the title and the buttons stay in the window and the rest scrolls.
 * Use it for every modal flow so mobile always feels native. Controlled:
 * open it from any button via `open` / `onOpenChange`.
 */
export function ResponsiveDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  initialFocus,
  className,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  children?: React.ReactNode
  footer?: React.ReactNode
  /** What gets the focus when it opens. Without it, the first control does. */
  initialFocus?: React.RefObject<HTMLElement | null>
  className?: string
}) {
  const desktop = useIsDesktop()

  if (desktop) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className={cn("flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-md", className)} initialFocus={initialFocus}>
          <DialogHeader className="shrink-0">
            <DialogTitle className="own-box pr-6 leading-snug break-words">{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {/* It scrolls on its own, so that the title and the buttons stay in a low window. The padding leaves room for a focus ring. */}
          {children && <div data-slot="dialog-body" className={cn(BODY, "-mx-4 -my-1 py-1")}>{children}</div>}
          {footer && <DialogFooter className="shrink-0">{footer}</DialogFooter>}
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} showSwipeHandle>
      <DrawerContent className={className} initialFocus={initialFocus}>
        <DrawerHeader>
          <DrawerTitle className="own-box break-words">{title}</DrawerTitle>
          {description && <DrawerDescription>{description}</DrawerDescription>}
        </DrawerHeader>
        {children && <div className={cn(BODY, "flex-1 pt-2 pb-4")}>{children}</div>}
        {footer && <DrawerFooter className="pb-[calc(1rem+env(safe-area-inset-bottom))] [&>*]:w-full">{footer}</DrawerFooter>}
      </DrawerContent>
    </Drawer>
  )
}
