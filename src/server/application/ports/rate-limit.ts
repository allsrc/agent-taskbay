export class RateLimitError extends Error {
  readonly status = 429;
  constructor() { super("Too many requests. Try again shortly."); }
}
