import { readFile } from "node:fs/promises";
import { ExplainedError } from "../../domain/explained-error";

/** The older `agents.json` file is read for import only and is never overwritten. */
export async function readLegacyAgentUrls(filePath: string): Promise<string[]> {
  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { /* Refused below. */ }
  if (!Array.isArray(parsed) || parsed.some((entry) =>
    !entry || typeof entry !== "object" || typeof entry.cardUrl !== "string")) {
    throw new ExplainedError("Legacy agents.json must be an array of entries with cardUrl strings.");
  }
  return parsed.map((entry: { cardUrl: string }) => entry.cardUrl);
}
