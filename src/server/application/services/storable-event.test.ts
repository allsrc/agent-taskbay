import { describe, expect, it } from "vitest";
import { eventDigest } from "./event-identity";
import { externalizeBinary } from "./protocol-archive";
import { storableEvent, storedId } from "./storable-event";
import { MAX_STORED_BYTES } from "../ports/artifact-store";

const long = (name: string) => name.padEnd(600, "x");

describe("an event from an agent", () => {
  it("keeps the bytes of an event that can be stored, so it is recognized when it comes again", () => {
    const event = { task: { id: "t", contextId: "c", status: { state: "TASK_STATE_WORKING", timestamp: "0001-01-01T00:00:00Z", message: { messageId: "m", role: "ROLE_AGENT", parts: [{ text: "😀" }] } },
      history: [{ messageId: "h", role: "ROLE_USER", parts: [], referenceTaskIds: ["r"] }], artifacts: [{ artifactId: "a", parts: [{ data: { taskId: long("content") } }] }] } };
    expect(storableEvent(event)).toEqual(event);
    expect(eventDigest(storableEvent(event))).toBe(eventDigest(event));
  });

  it("shortens IDs that do not fit, each to one of its own, wherever the event carries them", () => {
    const [one, other] = [storedId(long("one")), storedId(`${long("one")}y`)];
    expect([one.length, one === other, storedId(one)]).toEqual([512, false, one]);
    const message = { messageId: long("m"), taskId: long("one"), contextId: long("c"), referenceTaskIds: [long("r")] };
    const short = { messageId: storedId(long("m")), taskId: one, contextId: storedId(long("c")), referenceTaskIds: [storedId(long("r"))] };
    expect(storableEvent({ task: { id: long("one"), contextId: long("c"), status: { state: "TASK_STATE_WORKING", message }, history: [message], artifacts: [{ artifactId: long("a") }] } }))
      .toEqual({ task: { id: one, contextId: storedId(long("c")), status: { state: "TASK_STATE_WORKING", message: short }, history: [short], artifacts: [{ artifactId: storedId(long("a")) }] } });
    expect(storableEvent({ artifactUpdate: { taskId: long("one"), contextId: "c", artifact: { artifactId: long("a") } } })).toEqual({ artifactUpdate: { taskId: one, contextId: "c", artifact: { artifactId: storedId(long("a")) } } });
    expect(storableEvent({ message })).toEqual({ message: short });
  });

  it("drops a date and a state that no column takes", () => {
    expect(storableEvent({ statusUpdate: { taskId: "t", status: { state: "S".repeat(65), timestamp: "+012026-01-01T00:00:00Z" } } })).toEqual({ statusUpdate: { taskId: "t", status: { state: "TASK_STATE_UNSPECIFIED" } } });
  });
});

describe("the files of an event", () => {
  const kept: Uint8Array[] = [];
  const store = { put: async (_organization: string, bytes: Uint8Array) => { kept.push(bytes); return { objectKey: "o/d", digest: "d", sizeBytes: bytes.byteLength }; } } as never;
  const parts = async (...raw: string[]) => ((await externalizeBinary({ message: { parts: raw.map((item, index) => ({ raw: item, filename: `${index}.bin` })) } }, "o", store)).event as { message: { parts: Array<Record<string, unknown>> } }).message.parts;

  it("keeps one of a few megabytes", async () => {
    kept.length = 0;
    expect((await parts(Buffer.alloc(5_000_000, 7).toString("base64")))[0]).toMatchObject({ url: "/api/artifacts/d", filename: "0.bin" });
    expect(kept[0].byteLength).toBe(5_000_000);
  });

  it("says so in place of one that is damaged or too large, and keeps the others", async () => {
    expect(await parts("@@@", Buffer.alloc(MAX_STORED_BYTES + 1).toString("base64"), "QUJD")).toMatchObject([
      { text: "[The file \"0.bin\" was not kept: its content is damaged.]" }, { text: "[The file \"1.bin\" was not kept: it is larger than 16 MB.]" }, { filename: "2.bin" }]);
  });
});
