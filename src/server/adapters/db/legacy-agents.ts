import { readFile } from "node:fs/promises";

/** The older `agents.json` file is read for import only and is never overwritten. */
export async function readLegacyAgentUrls(filePath: string): Promise<string[]> {
  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const parsed: unknown = JSON.parse(content);
  if (!Array.isArray(parsed) || parsed.some((entry) =>
    !entry || typeof entry !== "object" || typeof entry.cardUrl !== "string")) {
    throw new Error("Legacy agents.json must be an array of entries with cardUrl strings.");
  }
  return parsed.map((entry: { cardUrl: string }) => entry.cardUrl);
}
