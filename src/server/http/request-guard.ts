import { notStorable } from "../../shared/storable";

const MAX_REQUEST_BYTES = 16 * 1024 * 1024;

export class RequestValidationError extends Error {
  readonly status = 400;
}

/** The body as it was sent, empty when there is none. The byte limit is enforced while it arrives, before an unbounded body is allocated. */
export async function readRequestBytes(request: Request, limit = MAX_REQUEST_BYTES): Promise<Uint8Array> {
  const tooLarge = () => new RequestValidationError(`Request body exceeds the ${Math.floor(limit / 1024 / 1024)} MB limit.`);
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > limit) throw tooLarge();
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

/** Parse JSON within the byte limit. Text that could not be stored later is refused here, for every route. */
export async function readJsonRequest<T>(request: Request): Promise<T> {
  const bytes = await readRequestBytes(request);
  if (!request.body) throw new RequestValidationError("Request body is required.");

  let body: T;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    throw new RequestValidationError("Invalid request JSON.");
  }
  const reason = notStorable(body);
  if (reason) throw new RequestValidationError(reason);
  return body;
}
