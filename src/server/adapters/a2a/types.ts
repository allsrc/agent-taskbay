import type { SidebandEvent } from "../../../shared/types";
import type { CardTrust } from "../auth/card-trust";
import type { WireEvent } from "../outbound-http/types";

export type ComplianceSeverity = "error" | "warning" | "info";

export interface ComplianceIssue {
  id: string;
  severity: ComplianceSeverity;
  path: string;
  message: string;
  spec?: string;
}

export interface ComplianceReport {
  version: "1.0" | "0.3" | "unknown";
  score: number;
  counts: Record<ComplianceSeverity, number>;
  issues: ComplianceIssue[];
  passed: string[];
}

export interface DiscoverResponse {
  trust?: CardTrust;
  resolvedCardUrl?: string;
  card: Record<string, unknown>;
  rawCard: Record<string, unknown>;
  report: ComplianceReport;
  telemetry: WireEvent[];
  latencyMs: number;
  sideband?: {
    advertisedUris: string[];
    negotiatedUris: string[];
    /** Extensions the card marks `required: true`. */
    requiredUris?: string[];
    /** Required extensions Taskbay does not support. */
    unsupportedRequiredUris?: string[];
  };
}

export type OperationAction =
  | "send"
  | "getTask"
  | "listTasks"
  | "cancelTask"
  | "extendedCard"
  | "createPushConfig"
  | "getPushConfig"
  | "listPushConfigs"
  | "deletePushConfig";

export interface OperationResponse {
  /** Effective routing tenant, after resolving the selected AgentInterface's default. */
  tenant?: string;
  cardTrust?: CardTrust;
  result: unknown;
  telemetry: WireEvent[];
  latencyMs: number;
  protocolVersion: string;
  transport: string;
  diagnostics?: ComplianceIssue[];
  sessionId?: string;
  requestId?: string;
  negotiatedExtensions?: string[];
  sidebandEvents?: SidebandEvent[];
  traceId?: string;
}
