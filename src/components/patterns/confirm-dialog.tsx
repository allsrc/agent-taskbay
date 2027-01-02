"use client"

import { useCallback, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { ResponsiveDialog } from "@/components/patterns/responsive-dialog"

export type ConfirmOptions = {
  title: React.ReactNode
  description?: React.ReactNode
  /** What the confirmation will act on, shown in the body (for example the exact content being sent). */
  body?: React.ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** Removes or stops something: the confirming button is red and focus starts on Cancel. */
  destructive?: boolean
  /** Cannot be undone, such as sending an approval: focus starts on Cancel, so pressing Enter twice does not confirm. */
  irreversible?: boolean
}

/**
 * An in-app replacement for `window.confirm`: a styled dialog on desktop and a bottom sheet on phones.
 * `confirm(options)` resolves to true when the person confirms and false when they cancel or dismiss it.
 * Render the returned `dialog` element once in the component that calls `confirm`.
 */
export function useConfirm() {
  const [open, setOpen] = useState(false)
  // Kept while the dialog closes, so its text does not vanish before the dialog does.
  const [options, setOptions] = useState<ConfirmOptions | null>(null)
  const resolver = useRef<((value: boolean) => void) | null>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const confirmButton = useRef<HTMLButtonElement>(null)

  const settle = useCallback((value: boolean) => {
    resolver.current?.(value)
    resolver.current = null
    setOpen(false)
  }, [])

  const confirm = useCallback((next: ConfirmOptions) => {
    resolver.current?.(false)
    setOptions(next)
    setOpen(true)
    return new Promise<boolean>((resolve) => { resolver.current = resolve })
  }, [])

  const dialog = (
    <ResponsiveDialog
      open={open}
      onOpenChange={(next) => { if (!next) settle(false) }}
      title={options?.title ?? ""}
      description={options?.description}
      initialFocus={options?.destructive || options?.irreversible ? cancelButton : confirmButton}
      footer={
        <>
          <Button ref={cancelButton} variant="outline" onClick={() => settle(false)}>{options?.cancelLabel ?? "Cancel"}</Button>
          <Button ref={confirmButton} variant={options?.destructive ? "destructive" : "default"} onClick={() => settle(true)}>
            {options?.confirmLabel ?? "Confirm"}
          </Button>
        </>
      }
    >
      {options?.body}
    </ResponsiveDialog>
  )

  return { confirm, dialog }
}
