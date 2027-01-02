"use client";

import { reach, SESSION_ENDED } from "./api-fetch";
import { readSse } from "./sse";
import { CommandFailureError } from "./command-failure";
import type { OutgoingPart } from "./message-parts";
import type { DurableTaskView, SendConfig } from "../shared/task-types";

export interface StreamMeta {
  sessionId: string;
  requestId: string;
  protocolVersion: string;
  transport: string;
  negotiatedExtensions: string[];
}

export interface StreamCallbacks {
  onSnapshot?: (task: DurableTaskView) => void;
  onAccepted?: (commandId: string) => void;
  onTaskIdentity?: (identity: { localId: string; taskId: string; tenant: string }) => void;
  onMeta?: (meta: StreamMeta) => void;
  onEvent?: (event: unknown) => void;
  onSideband?: (event: unknown) => void;
  onError?: (message: string, kind?: string) => void;
}

/** Reads committed task snapshots and protocol events from the compatibility stream. */
export async function sendAndStream(
  agentId: string,
  body: {
    text?: string;
    tenant?: string;
    messageId?: string;
    skillId?: string;
    parts?: OutgoingPart[];
    taskId?: string;
    contextId?: string;
    resubscribe?: boolean;
    config?: SendConfig;
  },
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const response = await reach(`/api/agents/${agentId}/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (response.status === 401) window.dispatchEvent(new Event(SESSION_ENDED));
  for await (const { event, data } of readSse(response, signal)) {
    if (event === "accepted") callbacks.onAccepted?.((data as { commandId: string }).commandId);
    else if (event === "meta") callbacks.onMeta?.(data as StreamMeta);
    else if (event === "persisted") callbacks.onTaskIdentity?.(data as { localId: string; taskId: string; tenant: string });
    else if (event === "snapshot") callbacks.onSnapshot?.(data as DurableTaskView);
    else if (event === "a2a") callbacks.onEvent?.(data);
    else if (event === "sideband") callbacks.onSideband?.(data);
    else if (event === "error") {
      const { message = "Streaming request failed.", kind, details } = (data as { message?: string; kind?: string; details?: Record<string, unknown> } | undefined) ?? {};
      callbacks.onError?.(message, kind);
      throw new CommandFailureError(message, { kind, details });
    }
  }
}
