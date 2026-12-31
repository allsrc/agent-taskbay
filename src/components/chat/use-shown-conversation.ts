"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";

const keyIn = (path: string) => (path.startsWith("/chat/") ? decodeURIComponent(path.slice("/chat/".length)) : undefined);

/**
 * Which conversation the address names, and when the screen must start over for it. A new chat becomes a conversation without a
 * navigation: the screen puts the key in the address itself and says so with `adopt`. Next.js then still shows the page of the new
 * chat, so "New conversation" and the browser's Back would keep what was on screen. `visit` changes for those, and not for `adopt`.
 */
export function useShownConversation() {
  const open = keyIn(usePathname() ?? "");
  const [shown, setShown] = useState({ visit: 0, key: open });
  const [last, setLast] = useState(open);
  if (open !== last) {
    setLast(open);
    if (open !== shown.key) setShown({ visit: shown.visit + 1, key: open });
  }
  return { ...shown, adopt: (key: string) => setShown((now) => ({ ...now, key })) };
}
