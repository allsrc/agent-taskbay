# Connect Slack

> Who this is for: administrators who want people to get approvals and notices in Slack, and to decide there. You will have a Slack app of your own, your account linked to it, and a test message that proves that presses arrive.

Taskbay writes to each person in a direct message from your app. A card shows the approval. If you [allow it for an agent](connect-an-agent.md#who-hears-of-its-approvals), the card also shows the exact action with the buttons **Approve** and **Reject**. Pressing one is the same decision as in Taskbay, with the same rules about who may decide.

You create the Slack app yourself, in your workspace. Nothing goes through a server of the Taskbay project.

## Before you start

- The operator allows Slack for this installation: [`A2A_CHANNELS=slack`](../reference/configuration.md#notifications), the same for the web process and every worker, with `A2A_AUTH_ORIGIN` and the vault keys set.
- You are an administrator in Taskbay, and you may create and install apps in the Slack workspace. Some workspaces ask an administrator of Slack to approve an app first.
- The worker can open connections to `https://slack.com`, port 443. It connects directly and ignores the proxy variables of the environment.
- To decide in Slack, Slack has to reach Taskbay at an address that starts with `https://`. Without one, messages still arrive and open Taskbay, but have no buttons to decide.

If the console is internal, publish only the path `/api/webhooks/channels/` under a public address. Everything else can stay closed. The proxy in front must pass the body on unchanged, because Slack signs its exact bytes, and must not ask for a login of its own. Put a limit per caller there too.

## Set it up

Open **Admin**, then **Channels**, then **Slack**. A later step opens when the one before is done. You can leave the page and come back.

1. **Create the app.** Leave **Address Slack can reach** empty if the console is public, or enter the public address. Choose **Continue**, then **Create the app in Slack**. Slack opens with everything filled in. Pick your workspace and create the app. If the link does not work, choose **Copy the settings**, and in Slack **Create New App**, **From a manifest**.
2. **Install it to your workspace.** In Slack, open **Install App** and install it.
3. **Paste two values.** Copy the **Bot User OAuth Token** (`xoxb-…`, under **Install App**) and the **Signing Secret** (under **Basic Information**) into Taskbay, and choose **Save and check**. Both are stored encrypted and never shown again.
4. **Link your own account.** In **Settings**, enter the email address you use in Slack, or your member ID (in Slack: your profile, **Copy member ID**). Slack sends you a code. Type it into Taskbay. Everybody does this for themselves.
5. **Send yourself a test.** Choose **Send me a test**, and press **Confirm that this works** in the message. It proves that Slack can reach Taskbay. Until then cards have no buttons.

Then open an agent and choose when its titles and exact actions are shown in Slack. This is off at first, and without it a card only says which agent asks, how risky it is and when it expires.

### What the app may do

| Right | Why |
| --- | --- |
| `chat:write` | Send messages and change them |
| `im:write` | Open a direct message with a person |
| `users:read` | See whether somebody is a member, a guest or a bot |
| `users:read.email` | Find somebody by address |

The app cannot read messages. If somebody gives it more rights, the page names them. To take one away, remove it in Slack under **OAuth & Permissions**, remove the app from the workspace, install it again, and paste the new token. Installing it again alone is not enough, because [a token keeps every right it was given](https://docs.slack.dev/authentication/installing-with-oauth).

### Who looks after the app

- **Whoever can change this app can decide in the name of your reviewers.** They can send the presses somewhere else, and with them the keys that prove a press, for every agent whose actions are shown in Slack. Keep the list of collaborators short, and leave out people whose work is reviewed. Every decision made in Slack also appears in that person's notifications in Taskbay, and the audit trail names Slack.
- Install it with a shared administrator account, and add a second collaborator. If the person who installed it leaves the workspace, or the last collaborator does, Slack may remove it.

## Decide in Slack

- A card changes a moment after a press, usually within a few seconds. Until then it still shows its buttons. Pressing again does no harm: a press counts once.
- You can type a reason before you press. It is optional.
- When a person wrote the text, the card also shows what the agent asks now, because that is what the text would answer.
- When somebody else was faster, your card says who decided.
- A new version of a proposal comes as a new card. The old one loses its buttons.
- A press that Taskbay could not handle within five minutes does not count. The card says so and offers the buttons again.
- You need to have signed in to Taskbay within the last 14 days.

A card has no buttons, and opens Taskbay instead, when:

- the agent's actions are not shown in Slack, the risk is high, or the agent does not state a risk (unless an administrator allowed that);
- a person wrote the text, and the agent asks something else by now. Approved as it is, the text would not be sent. Read the question in Taskbay, and edit the text or ask for another version;
- it is a form, or Slack could not show the action, or the question of the agent, in full and unchanged. That is so for a text longer than 2,700 characters, and for one with something like `:name:` or `&amp;`, two spaces in a row, hidden characters, letters that are bold by themselves (Unicode has some for formulas), or right-to-left writing mixed with other text. A line of right-to-left writing must also start with a letter, and may end with punctuation, but not with a picture, a tick or a minus;
- Slack has not reached Taskbay yet since the address or a secret changed.

## Check it once

With a test workspace, two people, and an agent that asks for approvals:

1. Link one person by address and one by member ID. Try a wrong code.
2. Ask for approvals whose text has a line break, an emoji, `<!channel>` and a link. Compare each card with the approval page, character by character, on a computer and on a phone.
3. Reject one with a reason and one without. Look at both in Taskbay.
4. Approve one on the phone while the other person has it open. Both cards change. Look at what the lock screen and a desktop notification show.
5. Revise a proposal. A new card comes, and the old one has no buttons.
6. Stop the worker, press a button, wait six minutes, and start the worker. The card says that nothing was decided.
7. Turn the agent's setting off. Open cards lose their text and buttons within five minutes.

## Change or remove it

- **A new token or signing secret:** choose **Replace token or secret**. A field that stays empty keeps the stored value. Slack uses a new signing secret at once, so presses fail until you have pasted it. After that, send yourself a test again.
- **Another address:** save it in Taskbay. In Slack, open **Interactivity & Shortcuts**, switch **Interactivity** on if it is off, and enter the address that the page shows as **Request URL**.
- **A new Slack app in the same workspace:** turn the channel off first, so that the cards that are out lose their buttons, and then paste the values of the new app. Without that they keep them, because the new app cannot change cards of the old one. A press on such a card does not count. Decide those approvals in Taskbay.
- **Another workspace:** turn the channel off and forget it first. Links and cards belong to one workspace.

## When it fails

| What you see | Cause | Fix |
| --- | --- | --- |
| "Slack no longer accepts the token." | The app was removed or the token was revoked. Or, if the log of the worker names `accesslimited` or `invalid_auth`, a list of allowed IP addresses in Slack does not name the worker. With `two_factor_setup_required` Slack wants two-factor sign-in to be set up first | Install the app again and paste the new token, or correct the setting in Slack and keep the token |
| "The app in Slack lacks a permission or a setting that Taskbay needs." | A right is missing, or the **Messages Tab** is turned off under **App Home**. The log of the worker names what is missing | Switch the tab on; the token stays. For a right, add it under **OAuth & Permissions**, install the app again and paste its token |
| "Slack does not let the app write to people." | A rule of the workspace (`restricted_action` in the log), administrators who stopped messages (`ekm_access_denied`), or a free workspace that sends too many (`message_limit_exceeded`) | Ask an administrator of Slack. The token stays, and the messages wait |
| "This token belongs to another workspace." | The app was installed somewhere else | Use the right token, or turn the channel off and forget it |
| Slack shows a warning beside a button, and the card stays as it is | Slack did not reach Taskbay, or Taskbay refused the request: another signing secret, another app, or a clock that is more than five minutes off | Send yourself a test. Compare the **Request URL** in Slack with the address on the page |
| "Nobody in this Slack workspace uses that address." | Another address in Slack, or a deactivated account | Use the member ID |
| "Only members of this workspace can link." | A guest, a bot, or somebody whose own workspace is another one | They decide in Taskbay |
| A message is listed under **Not sent** | Slack refused it for good. The log of the worker has Slack's name for the error, as in `Slack refused chat.postMessage: 200 invalid_blocks` | The approval is in Taskbay |

## Limits

- **Not tried with a real workspace yet.** The tests use a stand-in that follows Slack's documentation. Open questions are whether Slack sends the typed reason along with a press, and whether it shows `:name:` and `&amp;` as they are. If it does not send the reason, the decision counts and says "No reason given". Cards with the other two have no buttons, so nothing wrong can be approved.
- **The lock screen** of a phone shows only the heading and the agent's name. A notification of Slack on a computer takes its text from the message itself and can show more of it.
- **Screen readers** read only that one line of a message with buttons, as Slack documents. Open the approval in Taskbay to have it read in full.
- What was sent stays in Slack's history under your retention rules, also after a card was emptied. Exports can contain it.
- Somebody's state in Slack is checked when they link, not later. A member who becomes a guest and still signs in to Taskbay can go on deciding, if Taskbay lets them. Deactivate people in Taskbay.
- In an Enterprise organization, install the app in one workspace. People whose own workspace is another one cannot link, and an app that is installed for the whole organization cannot receive presses.
- One Slack app per installation. Two installations must not share one.
- GovSlack is not supported. It has another address.

## Related

- [Notifications](notifications.md)
- [Approvals and ownership](approvals-and-ownership.md)
- [Configuration reference](../reference/configuration.md#notifications)
- [Threat model](../security/threat-model.md)
