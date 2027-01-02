"use client";

import { createContext, useContext } from "react";

export interface Session { userId: string; displayName: string; role: string; development: boolean }

const SessionContext = createContext<Session | undefined>(undefined);

/** Gives every screen the signed-in person that the app shell received from the server. For wording only: the server decides. */
export function SessionProvider({ session, children }: { session: Session; children: React.ReactNode }) {
  return <SessionContext value={session}>{children}</SessionContext>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession needs a SessionProvider above it.");
  return session;
}
