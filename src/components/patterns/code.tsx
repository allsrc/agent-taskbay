"use client"

import * as React from "react"
import { toast } from "sonner"
import { copyToClipboard } from "@/lib/clipboard"

export function useCopy(timeout = 1500) {
  const [copied, setCopied] = React.useState(false)
  const copy = React.useCallback(
    async (value: string, label?: string) => {
      if (await copyToClipboard(value)) {
        setCopied(true)
        if (label) toast.success(`${label} copied`)
        window.setTimeout(() => setCopied(false), timeout)
      } else {
        toast.error("Couldn’t access the clipboard")
      }
    },
    [timeout]
  )
  return { copied, copy }
}
