/** The bytes of a file that came as base64, or undefined when it is damaged. No pattern does this: one that matches a file of a few MB runs out of stack. */
export function decodeBinary(raw: string): Buffer | undefined {
  const bytes = Buffer.from(raw, "base64");
  const padding = raw.endsWith("==") ? 2 : raw.endsWith("=") ? 1 : 0;
  // The decoder skips what is not base64, so damaged text gives fewer bytes than its length promises.
  return raw.length % 4 === 0 && bytes.byteLength === (raw.length / 4) * 3 - padding ? bytes : undefined;
}
