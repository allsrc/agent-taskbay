"use client";

import { ShieldAlert } from "lucide-react";
import { Callout } from "@/components/patterns/data-display";
import { Switch } from "@/components/ui/switch";
import { useAgentSetting } from "./use-agent-setting";

/**
 * An Agent Card can require an extension Taskbay does not support. Sending is then blocked; an administrator can allow it, and that is audited.
 * The extension URIs come from the agent and are shown only as text.
 */
export function RequiredExtensionsNotice({ agentId, unsupported, override, admin, onChanged }: {
  agentId: string;
  unsupported: string[];
  override: boolean;
  admin: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const { saving, error, save } = useAgentSetting(agentId, onChanged);
  if (!unsupported.length) return null;

  return (
    <Callout
      tone={override ? "warning" : "danger"}
      icon={ShieldAlert}
      title="This agent requires an extension Taskbay does not support"
      action={admin ? (
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={override} disabled={saving} onCheckedChange={(next) => void save({ extensionOverride: next })} aria-label="Allow sending without the required extension" />
          <span>Allow sending without it (audited)</span>
        </label>
      ) : undefined}
    >
      <p>{override ? "Sending is allowed because an administrator overrode this. The agent may not behave as it expects." : "Sending is blocked while this is the case."}</p>
      <ul className="mt-1.5 space-y-0.5">
        {unsupported.map((uri) => <li key={uri} className="font-mono text-xs break-all">{uri}</li>)}
      </ul>
      {!admin && <p className="mt-1.5">Ask an administrator if you need to send anyway.</p>}
      {error && <p role="alert" className="text-danger mt-1.5">{error}</p>}
    </Callout>
  );
}
