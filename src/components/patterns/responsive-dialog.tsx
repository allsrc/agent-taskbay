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

/**
 * One overlay API, two native presentations:
 * a centred dialog on desktop and a swipeable bottom sheet on phones.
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
        <DialogContent className={cn("sm:max-w-md", className)} initialFocus={initialFocus}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {children}
          {footer && <DialogFooter>{footer}</DialogFooter>}
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange} showSwipeHandle>
      <DrawerContent className={className} initialFocus={initialFocus}>
        <DrawerHeader>
          <DrawerTitle>{title}</DrawerTitle>
          {description && <DrawerDescription>{description}</DrawerDescription>}
        </DrawerHeader>
        {children && <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-4">{children}</div>}
        {footer && <DrawerFooter className="pb-[calc(1rem+env(safe-area-inset-bottom))] [&>*]:w-full">{footer}</DrawerFooter>}
      </DrawerContent>
    </Drawer>
  )
}
