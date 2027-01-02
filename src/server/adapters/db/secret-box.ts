import { createHmac, hkdfSync } from "node:crypto";
import { CompactEncrypt, compactDecrypt, decodeProtectedHeader } from "jose";
import type { SecretBox } from "../../application/ports/secret-box";
import type { Sealed } from "../../domain/channel-model";
import { ExplainedError } from "../../domain/explained-error";
import type { JsonValue } from "../../domain/persistence-model";

const UNAVAILABLE = "Credential vault unavailable.";

/** The keys of `A2A_VAULT_KEYS`. New values are sealed with the active one; older ones stay readable as long as their key is listed. */
export function keyRing(environment: Readonly<Record<string, string | undefined>> = process.env) {
  let raw: Record<string, string>;
  try { raw = JSON.parse(environment.A2A_VAULT_KEYS || "{}") as Record<string, string>; } catch { throw new ExplainedError(UNAVAILABLE); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Object.keys(raw).length ||
    Object.entries(raw).some(([id, key]) => !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || !/^[0-9a-f]{64}$/i.test(key))) throw new ExplainedError(UNAVAILABLE);
  const active = environment.A2A_VAULT_ACTIVE_KEY;
  if (!active || !raw[active]) throw new ExplainedError(UNAVAILABLE);
  return { keys: raw, active };
}

/** Seals a value with the active key. `type` says what it is; a value of one type never opens as another. */
export async function sealValue(type: string, value: unknown): Promise<Sealed> {
  const { keys, active } = keyRing();
  const ciphertext = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(value)))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", kid: active, typ: type }).encrypt(Buffer.from(keys[active], "hex"));
  return { ciphertext, keyId: active };
}
export async function openSealed(type: string, { ciphertext, keyId }: Sealed): Promise<unknown> {
  const { keys } = keyRing();
  if (!keys[keyId]) throw new ExplainedError(UNAVAILABLE);
  const { plaintext, protectedHeader } = await compactDecrypt(ciphertext, Buffer.from(keys[keyId], "hex"), { keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"] });
  if (protectedHeader.kid !== keyId || protectedHeader.typ !== type) throw new ExplainedError(UNAVAILABLE);
  return JSON.parse(new TextDecoder().decode(plaintext));
}

/** The same value of the same type, sealed with the active key. */
export async function resealValue(sealed: Sealed): Promise<Sealed> {
  const type = String(decodeProtectedHeader(sealed.ciphertext).typ);
  return sealValue(type, await openSealed(type, sealed));
}

const SECRET = "taskbay-secret";
/** `SecretBox` with the key ring of the credential vault. */
export class VaultSecretBox implements SecretBox {
  seal(place: string, value: JsonValue) { return sealValue(SECRET, { place, value }); }
  async open(place: string, sealed: Sealed) {
    try {
      const payload = await openSealed(SECRET, sealed) as { place?: unknown; value: JsonValue };
      if (payload.place !== place) throw new Error();
      return payload.value;
    } catch { throw new ExplainedError(UNAVAILABLE); }
  }
  /** Digits only. The 32 bits behind them are nearly even over 100 million, and a code is good for a few tries only. */
  code(place: string, form: "digits") {
    const { keys, active } = keyRing();
    const key = Buffer.from(hkdfSync("sha256", Buffer.from(keys[active], "hex"), "", "channel-code", 32));
    const digest = createHmac("sha256", key).update(JSON.stringify([form, place])).digest();
    return String(digest.readUInt32BE(0) % 100_000_000).padStart(8, "0");
  }
}
