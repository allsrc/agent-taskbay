export type AuthConfig =
  | { type: "none" }
  | { type: "bearer"; token: string }
  | { type: "basic"; username: string; password: string }
  | { type: "apiKey"; name: string; value: string };

export interface ConnectionConfig {
  cardUrl: string;
  auth: AuthConfig;
  headers: Record<string, string>;
  interfaceUrl?: string;
  protocolBinding?: string;
  protocolVersion?: string;
  timeoutMs?: number;
  diagnosticMode?: boolean;
  /** Server-only resolved Plane B values. Never accepted from application request bodies. */
  credentialOrigins?: string[];
  secretValues?: string[];
  tls?: { cert?: string; key?: string; ca?: string };
}

export interface WireEvent {
  id: string;
  timestamp: string;
  phase: "request" | "response" | "stream" | "error";
  method?: string;
  url?: string;
  status?: number;
  durationMs?: number;
  headers?: Record<string, string>;
  body?: unknown;
}
