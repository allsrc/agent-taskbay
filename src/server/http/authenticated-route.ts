import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { personActor, type PersonActor, type Surface } from "../application/ports/actor";
import { AuthenticationError } from "../application/ports/identity";
import { authorize, type Permission } from "../application/services/authorization";
import { requiredOrigin, resolvePrincipal, SESSION_COOKIE } from "../runtime/identity";
import { memberRateLimit } from "../runtime/rate-limit";
import { retryAfter } from "./api-response";

/**
 * Authenticates all application HTTP entry points, before parsing bodies or accessing data, and tells the handler who is acting.
 * `surface` has no default, so a new route says how people reach it.
 */
export function authenticatedRoute<C>(permission: Permission, handler: (request: Request, context: C, actor: PersonActor) => Promise<Response>, surface: Surface) {
  return async (request: Request, context: C): Promise<Response> => {
    try {
      const jar = await cookies();
      const principal = await resolvePrincipal(jar.get(SESSION_COOKIE)?.value);
      if (!principal) throw new AuthenticationError();
      authorize(principal, permission);
      // A NUL in an ID or a filter would end in a database error. Bodies are checked where they are read.
      if (request.url.includes("%00")) return NextResponse.json({ error: { message: "The address contains a character that cannot be stored." } }, { status: 400, headers: { "Cache-Control": "no-store" } });
      await memberRateLimit(principal, permission);
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) verifyMutationOrigin(request);
      return await handler(request, context, personActor(principal, surface));
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : 503;
      return NextResponse.json({ error: { message: status === 401 ? "Sign in to continue." :
        status === 403 ? "This action is not permitted." : status === 429 ? "Too many requests. Try again shortly." : "Identity service unavailable." } },
      { status, headers: { "Cache-Control": "no-store", ...(status === 429 ? retryAfter(error) : {}) } });
    }
  };
}

export function verifyMutationOrigin(request: Request) {
  const required = requiredOrigin();
  const origin = request.headers.get("origin");
  const expected = required.development ? new URL(request.url).origin : required.origin;
  const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
  let developmentLoopback = false;
  if (required.development && origin) {
    try {
      const supplied = new URL(origin), target = new URL(expected);
      developmentLoopback = supplied.origin === origin && loopback.has(supplied.hostname) && loopback.has(target.hostname) &&
        supplied.protocol === target.protocol && supplied.port === target.port;
    } catch { /* Invalid Origin remains rejected. */ }
  }
  if (request.headers.get("sec-fetch-site") === "cross-site" || (origin && origin !== expected && !developmentLoopback) ||
    (!required.development && !origin)) {
    const error = new Error("Cross-origin request rejected.") as Error & { status: number };
    error.status = 403;
    throw error;
  }
}
