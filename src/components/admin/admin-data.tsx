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
  /** Why the last read failed, and why the last change was refused. Reading again only settles the first. */
  const [unread, setUnread] = useState("");
  const [refused, setRefused] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  // Reads are numbered, so a slow one never puts an older state back on the screen.
  const started = useRef(0), shown = useRef(0);

  /** Reads the organization and answers with the step that puts the result on the screen. A quiet one keeps a failure to itself. */
  const read = useCallback(async () => {
    const turn = ++started.current;
    const { next, failure } = await apiFetch<SecurityView>("/api/admin/security").then((value) => ({ next: value, failure: "" }),
      (cause: unknown) => ({ next: undefined, failure: failureFromError(cause, "Could not load the organization.").message }));
    return ({ quiet = false } = {}) => {
      if (turn < shown.current || (quiet && failure)) return;
      shown.current = turn;
      if (next) setData(next);
      setUnread(failure);
    };
  }, []);

  useEffect(() => {
    void read().then((show) => show());
    // Another administrator may have changed something while this tab was in the background. A failure here leaves the screen as it is.
    const onFocus = () => { void read().then((show) => show({ quiet: true })); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [read]);

  const reload = useCallback(async () => { (await read())(); }, [read]);

  const change = useCallback(async (input: Record<string, unknown>) => {
    setBusy(true); setSaved(false); setRefused("");
    const refusal = await apiFetch("/api/admin/security", { json: input }).then(() => "", (cause: unknown) => failureFromError(cause, "Could not make the change.").message);
    // After a refusal too: the reason is often that someone else changed the same thing first.
    await reload();
    setRefused(refusal); setSaved(!refusal); setBusy(false);
    return !refusal;
  }, [reload]);

  const error = refused || unread;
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
