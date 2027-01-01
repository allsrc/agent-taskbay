import { createHash } from "node:crypto";
import type { JsonValue } from "../../domain/persistence-model";

export function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
export function eventDigest(event: JsonValue) { return createHash("sha256").update(canonicalJson(event)).digest("hex"); }
/** An ID made of what a message is about. The same fact always has the same one, so it is stored once, and whoever knows the fact finds it. */
export const factId = (...fact: JsonValue[]) => eventDigest(fact).replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-8$3-8$4-$5");
/** The queued event that tells everyone else who may review a version, if nobody has decided by then. */
export const unansweredId = (requestId: string, revision: number) => factId("approval.unanswered", requestId, revision);
