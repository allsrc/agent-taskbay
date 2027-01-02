import { LOGIN_COOKIE, usesDevelopmentSignIn } from "@/server/runtime/identity";
import { beginSignIn, safeReturnTo } from "@/server/runtime/sign-in";
import { redirectTo, redirectToFailure } from "../redirects";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const returnTo = query.get("returnTo");
  if (usesDevelopmentSignIn()) return redirectTo(safeReturnTo(returnTo));
  try {
    const { url, attempt } = await beginSignIn({ returnTo, chooseAccount: query.get("chooseAccount") === "1" });
    const response = redirectTo(url.href);
    // Longer than the attempt is valid, so that coming back too late still leads to the page the person wanted.
    response.cookies.set(LOGIN_COOKIE, attempt, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 3600 });
    return response;
  } catch (error) { return redirectToFailure(error); }
}
