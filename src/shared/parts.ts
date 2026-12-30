/** One piece of message or artifact content, in the form every screen and projection reads. */
export interface NormalizedPart {
  id: string;
  kind: "text" | "data" | "url" | "raw" | "unknown";
  value: unknown;
  mediaType: string;
  filename?: string;
  metadata?: Record<string, unknown>;
}

export interface AssembledArtifact {
  artifactId: string;
  name?: string;
  description?: string;
  parts: NormalizedPart[];
  complete: boolean;
  /** Number of protocol artifact snapshots/chunks merged into this view. */
  updateCount: number;
}
