/** A request about a channel or a link that cannot be carried out. The text is for the person who asked. */
export class ChannelError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 429) { super(message); }
}
