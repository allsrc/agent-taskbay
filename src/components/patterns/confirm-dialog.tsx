"use client"

import { useCallback, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { ResponsiveDialog } from "@/components/patterns/responsive-dialog"

export type ConfirmOptions = {
  title: string
  description?: React.ReactNode
  /** What the confirmation will act on, shown in the body (for example the exact content being sent). */
  body?: React.ReactNode
  confirmLabel?: string
  cancelLabel?: string
  destructive?: boolean
}

/**
 * An in-app replacement for `window.confirm`: a styled dialog on desktop and a bottom sheet on phones.
 * `confirm(options)` resolves to true when the person confirms and false when they cancel or dismiss it.
 * Render the returned `dialog` element once in the component that calls `confirm`.
 */
export function useConfirm() {
  const [options, setOptions] = useState<ConfirmOptions | null>(null)
  const resolver = useRef<((value: boolean) => void) | null>(null)

  const settle = useCallback((value: boolean) => {
    resolver.current?.(value)
    resolver.current = null
    setOptions(null)
  }, [])

  const confirm = useCallback((next: ConfirmOptions) => {
    resolver.current?.(false)
    setOptions(next)
    return new Promise<boolean>((resolve) => { resolver.current = resolve })
  }, [])

  const dialog = (
    <ResponsiveDialog
      open={options !== null}
      onOpenChange={(open) => { if (!open) settle(false) }}
      title={options?.title ?? ""}
      description={options?.description}
      footer={
        <>
          <Button variant="outline" onClick={() => settle(false)}>{options?.cancelLabel ?? "Cancel"}</Button>
          <Button variant={options?.destructive ? "destructive" : "default"} onClick={() => settle(true)} autoFocus>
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
