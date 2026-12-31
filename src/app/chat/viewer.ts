import { cookies } from "next/headers";
import { resolvePrincipal, SESSION_COOKIE } from "@/server/runtime/identity";

/** Who looks at the page, so that a conversation says "You" only for them. Undefined without a session: the shell then shows the sign-in instead. */
export async function viewerId(): Promise<string | undefined> {
  const jar = await cookies();
  return (await resolvePrincipal(jar.get(SESSION_COOKIE)?.value).catch(() => undefined))?.userId;
}
