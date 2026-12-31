/**
 * Whether people may approve work they had a part in. `A2A_APPROVAL_SELF_REVIEW` says so; when it is not set, only development
 * sign-in allows it, where there is one person. It reads the sign-in mode by itself, because a worker runs without the sign-in settings.
 */
export function selfReviewAllowed(environment: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const setting = environment.A2A_APPROVAL_SELF_REVIEW;
  if (setting === "allow") return true;
  if (setting === "deny") return false;
  if (setting) throw new Error("A2A_APPROVAL_SELF_REVIEW must be allow or deny.");
  return developmentSignIn(environment);
}

/** Whether this installation has development sign-in, which has one person and keeps no sessions. */
export function developmentSignIn(environment: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return environment.A2A_AUTH_MODE ? environment.A2A_AUTH_MODE === "development" : environment.NODE_ENV !== "production";
}
