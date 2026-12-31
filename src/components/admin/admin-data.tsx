"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { SecurityView } from "@/lib/admin-access";
import { apiFetch } from "@/lib/api-fetch";
import { failureFromError } from "@/lib/command-failure";

interface AdminData {
  data?: SecurityView;
  error: string;
  busy: boolean;
  /** Reads people, teams and grants again. */
  reload: () => Promise<void>;
  /** Send one access change (person, team, member or grant) and reload. Returns whether it worked. */
  change: (input: Record<string, unknown>) => Promise<boolean>;
}

const AdminContext = createContext<AdminData | null>(null);

/** Loads the organization's people, teams and grants once for every Admin screen. The layout mounts it for administrators only. */
export function AdminDataProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<SecurityView>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  // Only the latest read counts, so a slow one never puts an older state back on the screen.
  const latest = useRef(0);

  const read = useCallback(async () => {
    const turn = ++latest.current;
    const next = await apiFetch<SecurityView>("/api/admin/security");
    return () => { if (turn === latest.current) setData(next); };
  }, []);
  /** Shows what was read and answers with the reason when that failed. */
  const refresh = useCallback(() => read().then((show) => { show(); return ""; }, (cause: unknown) => failureFromError(cause, "Could not load the organization.").message), [read]);

  useEffect(() => {
    void refresh().then(setError);
    // Another administrator may have changed something while this tab was in the background. A failure here leaves the screen as it is.
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const reload = useCallback(async () => { setError(await refresh()); }, [refresh]);

  const change = useCallback(async (input: Record<string, unknown>) => {
    setBusy(true); setSaved(false); setError("");
    const refused = await apiFetch("/api/admin/security", { json: input }).then(() => "", (cause: unknown) => failureFromError(cause, "Could not make the change.").message);
    // After a refusal too: the reason is often that someone else changed the same thing first.
    const unread = await refresh();
    setError(refused || unread); setSaved(!refused); setBusy(false);
    return !refused;
  }, [refresh]);

  const value = useMemo(() => ({ data, error, busy, reload, change }), [data, error, busy, reload, change]);
  return (
    <AdminContext.Provider value={value}>
      {/* A change shows as a moved or missing row, which a screen reader does not notice. */}
      <p role="status" className="sr-only">{saved ? "Saved." : ""}</p>
      {children}
    </AdminContext.Provider>
  );
}

export function useAdminData(): AdminData {
  const value = useContext(AdminContext);
  if (!value) throw new Error("useAdminData must be used inside the Admin layout.");
  return value;
}
