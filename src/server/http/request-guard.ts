import { notStorable } from "../../shared/storable";

const MAX_REQUEST_BYTES = 16 * 1024 * 1024;

export class RequestValidationError extends Error {
  readonly status = 400;
}

/** Parse JSON while enforcing a byte limit before allocating an unbounded body. Text that could not be stored later is refused here, for every route. */
export async function readJsonRequest<T>(request: Request): Promise<T> {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    throw new RequestValidationError(`Request body exceeds the ${Math.floor(MAX_REQUEST_BYTES / 1024 / 1024)} MB limit.`);
  }
  if (!request.body) throw new RequestValidationError("Request body is required.");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw new RequestValidationError(`Request body exceeds the ${Math.floor(MAX_REQUEST_BYTES / 1024 / 1024)} MB limit.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  let body: T;
  try {
    body = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as T;
  } catch {
    throw new RequestValidationError("Invalid request JSON.");
  }
  const reason = notStorable(body);
  if (reason) throw new RequestValidationError(reason);
  return body;
}
