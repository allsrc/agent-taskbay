import type { ComponentType } from "react";
import type { ChannelKind, ChannelSettingsView } from "@/shared/channel-types";
import { EmailForm } from "./email-form";
import { SlackForm } from "./slack-form";
import { WebhookForm } from "./webhook-form";

/** What one kind of channel asks an administrator. The page around it has the state, the version, the errors and the other actions. */
export interface ChannelFormProps {
  settings: ChannelSettingsView;
  /**
   * `config` may be `settings.config` with changes: what the check found is ignored, and an optional field may be empty. A secret that is left
   * out or empty keeps the stored one. Rejects when nothing was saved.
   */
  save(input: { config: Record<string, unknown>; secret?: Record<string, string> }): Promise<void>;
  saving: boolean;
}
/** The form of each kind, one line each. A kind without one cannot be set up in the browser. */
export const CHANNEL_FORMS: Partial<Record<ChannelKind, ComponentType<ChannelFormProps>>> = {
  email: EmailForm,
  slack: SlackForm,
  webhook: WebhookForm,
};
