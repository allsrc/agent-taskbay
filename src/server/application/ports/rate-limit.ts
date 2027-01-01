export class RateLimitError extends Error {
  readonly status = 429;
  /** `retryAfterMs`: when the budget is there again. */
  constructor(readonly retryAfterMs = 60_000) { super(`Too many requests. Try again ${retryAfterMs > 60_000 ? `in ${Math.ceil(retryAfterMs / 60_000)} minutes` : "shortly"}.`); }
}
