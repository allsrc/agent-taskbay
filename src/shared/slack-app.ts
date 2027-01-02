/** The Slack app that an administrator creates: what Taskbay asks for, in one place for the page that makes it and the check that reads it back. */

/** Everything the app may do: write to people, open a conversation with one, and find one by ID or by address. It cannot read a message. */
export const SLACK_SCOPES: readonly string[] = ["chat:write", "im:write", "users:read", "users:read.email"];

/**
 * The app as Slack's own description of one. It subscribes to no events and has no address for a login. Slack calls only addresses with
 * https, so without one the app can write to people, and its cards have no buttons that decide.
 */
export function slackManifest(receivesAt: string | null) {
  return {
    _metadata: { major_version: 1 },
    display_information: { name: "Agent approvals", description: "Sends approval requests to the people who can decide them." },
    features: {
      // Without the messages tab nobody can be written to. Read only: nobody answers there.
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: true },
      bot_user: { display_name: "Agent approvals", always_online: false },
    },
    oauth_config: { scopes: { bot: [...SLACK_SCOPES] } },
    settings: {
      interactivity: receivesAt?.startsWith("https://") ? { is_enabled: true, request_url: receivesAt } : { is_enabled: false },
      org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false,
    },
  };
}

/** Opens Slack with that description filled in. It holds no secret, but the address of this installation. */
export const slackCreateLink = (receivesAt: string | null): string => `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(slackManifest(receivesAt)))}`;
