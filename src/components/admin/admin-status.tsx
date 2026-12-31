"use client";

import { useEffect, useRef } from "react";
import { PageMessage } from "@/components/console/page";
import { Button } from "@/components/ui/button";
import type { SecurityView } from "@/lib/admin-access";
import { useAdminData } from "./admin-data";

/** Renders `children` once the organization data has loaded; otherwise the loading or error message. */
export function WhenLoaded({ children }: { children: (view: SecurityView) => React.ReactNode }) {
  const { data, error, reload } = useAdminData();
  if (data) return <>{children(data)}</>;
  if (!error) return <PageMessage>Loading…</PageMessage>;
  return <PageMessage role="alert"><span className="flex flex-col items-center gap-3">{error}<Button variant="outline" onClick={() => void reload()}>Try again</Button></span></PageMessage>;
}

/** Why the last change was refused. Scrolls itself into view, because the button may be far down a long list. */
export function ErrorLine() {
  const { error, data } = useAdminData();
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (error) line.current?.scrollIntoView({ block: "center" }); }, [error]);
  return error && data ? <p ref={line} role="alert" className="border-danger/30 bg-danger/10 text-danger rounded-lg border px-3 py-2 text-sm">{error}</p> : null;
}
