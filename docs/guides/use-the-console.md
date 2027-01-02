# Use the console: home, work, agents, administration and settings

> Who this is for: anyone who works in the Taskbay console day to day. You will have a map of every screen, know what each control does, and know which actions your role allows.

The console is the web app you open in the browser. The sidebar lists its screens. The server keeps every task, message and artifact, so you can close the tab and come back later. This page walks through each screen in sidebar order. Taskbay is stable (version `1.0.0`), with labels and layouts that may evolve between minor versions.

## Before you start

- You are signed in. Locally, `npm run dev` signs you in as a development administrator. See the [Quickstart](../quickstart.md).
- Your role decides what you can do. The console has three roles: **admin**, **operator** and **viewer**. "Reviewer" is not a role. It means an operator or admin who can decide an approval. See [Sign in and roles](sign-in-and-roles.md).
- An operator or viewer also needs a grant for each agent. Without one, that agent and its tasks do not appear at all.
- The UI hides some controls by role, but not all of them. The server always checks. If a button is visible but you lack the right, the action fails with "This action is not permitted."

| Action | admin | operator | viewer |
| --- | --- | --- | --- |
| Read agents, tasks, conversations and notifications | All agents | Granted agents | Granted agents |
| Send messages, answer forms, cancel tasks | Yes | With an "operate" grant | No |
| Add or remove agents | Yes | No | No |
| Organization-wide **Audit trail**, CSV export | Yes | No | No |
| Read one task's audit trail | Yes | With read access | With read access |
| **Administration** (people, teams, agent access, policies) | Yes | Not shown | Not shown |

## The sidebar

The sidebar has four destinations, one per job: **Home** (what needs you), **Work** (start and follow work), **Agents** (connect and inspect agents) and, for administrators only, **Admin** (people, teams, agent access, policies and the audit trail). **New chat**, above them, opens the agent picker from anywhere. At the bottom are **Notifications**, **Settings** (your own defaults), your identity menu, a **Light** / **System** / **Dark** theme switch, and the version of Agent Taskbay that is running (the package version, for example "Version 1.0.0").

On a medium screen the sidebar shrinks to an icon rail; from a large screen it shows labels. On a phone the bottom bar shows **Home**, **Work** and **Agents**, plus a **You** tab that opens a sheet with **Admin** (administrators), **Notifications**, **Settings**, your identity menu and the theme switch. The tab of the screen you are on is highlighted: **Work** on a chat, **Home** on an approval, **You** on Admin, Notifications and Settings.

**Home** shows a badge with the number of items that need you. What someone else must decide or answer, or what you can only read, is listed but not counted, and the list says why. **Notifications** shows your unread count. Both show "99+" above 99. **You** shows a dot when anything inside it has a count.

Screens that serve one of these jobs sit inside it: chats, **Find** (tasks started elsewhere) and **How tasks connect** are part of **Work**, and approval pages are part of **Home**. Opening the console root (`/`) takes you to **Home**.

The browser tab carries the name of the open screen, such as the title of a task or an approval, so you can tell several tabs apart.

You can work with the keyboard alone. The first press of Tab offers **Skip to the content**. An item you open from a list takes the focus, so the next Tab is inside it; **Back to the list**, the first thing there, returns to its row.

A step that cannot be undone, such as **Approve and send**, or that removes something asks first, and starts on **Cancel**: pressing Enter twice does not confirm it.

## Home

**Home** is where the console opens (URL `/inbox`). The list on the left is the inbox: approvals and tasks waiting on you, with the views and filters described in [Approvals and ownership](approvals-and-ownership.md#find-work-the-inbox). A task waiting on an open approval is listed once, as that approval. The list stays beside the item you open, with your filters.

With nothing selected, the right side shows where you left off: how many items need you, or "You're all caught up", **Recent conversations** (up to five, with **All work**), and **Agents** (each starts a chat, or opens the agent if you cannot send to it; **Manage** opens Agents). With no agent connected yet, it shows three steps instead, and for an administrator **Connect agent** opens the connect dialog directly.

![Home with a pending approval, recent conversations and the connected sample agents](../images/home.png)

## Agents

**Agents** lists the agents you can see, from their last known cards. A dot says how each one is, and any other status than **Reachable** also stands in the row:

| Status | Meaning |
| --- | --- |
| **Reachable** | The last check brought an Agent Card that Taskbay can use. |
| **Not supported** | The agent answers, but its card offers nothing Taskbay can use, for example only gRPC. |
| **Unreachable** | The last check failed. Its last card stays visible. |
| **Checking** | The first check has not finished yet. |

Opening the console, or coming back to its window, renews checks that are more than a minute old, in the background. See [When Taskbay asks an agent for its card](connect-an-agent.md#when-taskbay-asks-an-agent-for-its-card).

Each row shows the agent's nickname (or card name), its card name if it has a nickname, and the host and port of its card, so agents with the same name can be told apart. Use **Search agents or skills…** to filter by nickname, name, description, skill name or card URL.

![The sample agents, with the showcase card open](../images/agents.png)

Select an agent to see its card: what it can do first, then how Taskbay reaches it. The settings (the mode of **Task discovery**, those of **Approvals**, **Nickname** and **Stream replay**) come last, and only administrators can change them.

- **Skills**: name and description of each public skill. Extra skills from a fetched extended card follow with an **Authenticated** pill; they cannot be selected for routing or grants.
- **Capabilities**: streaming, push notifications, extended card, and the advertised extension URIs.
- **Security**: the card signature result, advertised security schemes, and default input and output modes.
- **Connection**: the binding, interface URL, protocol version, tenant or tenants, and how each advertised extension is used (negotiated, ignored, or required but not supported). See [Reading the Connection card](connect-an-agent.md#reading-the-connection-card).
- **Task discovery**: how Taskbay finds tasks other systems started on this agent (**Browse only**, **Off**), with **Browse tasks** for people who may use it. Administrators choose the mode; the choices a deployment forbids are disabled and say so. Everyone else reads what applies. See [Task discovery](connect-an-agent.md#task-discovery).
- **Approvals**: who hears of the agent's approvals, and whether they can be decided in a chat. It is there only if the installation can write to people in Slack or by email, or if the agent has an approval team. See [Who hears of its approvals](connect-an-agent.md#who-hears-of-its-approvals).
- **Nickname**: your own name for the agent, which replaces the card name across the console. It must be unique. See [Nickname](connect-an-agent.md#2-register-it).

**Start chat** opens a new chat with that agent. It appears when the agent is reachable, Taskbay can talk to it and you may send to it. If you may not, the page says **You cannot send to this agent** and which access is missing. **Refresh Agent Card** asks the agent for its card now, for example after its owner changed it. When something is wrong with the agent, a notice says what and offers **Check now**, which does the same. **Remove** appears for administrators, for agents added in the console, not for agents configured through environment variables, and asks "Remove this agent from the catalog?" first.

### Fetch the extended card

When the public card advertises it, administrators see **Fetch** in the **Extended card** row under **Capabilities**. After a fetch it shows **Fetched** and the time, with **Refresh**. Readers with whole-agent access see the extra skills and authenticated capability values; a skill-only grant does not expose them.

**Not configured on this agent** is neutral. **Fetch failed** offers **Retry** and keeps the last good card. Taskbay uses the agent's stored credential and normal network and signature checks. See [Extended Agent Card](connect-an-agent.md#extended-agent-card) for limits and the sample agent.

### Browse an agent's tasks

**Browse tasks** (in the **Task discovery** card; operators and administrators) opens **Find tasks** for that agent, a full page also reachable from **Find** at the top of **Work**. It shows the agent's task list, read live from the agent with the agent's own credential. Pick the agent at the top of the page. Use it to find work another system started.
Filter by **State** or **Context ID**, page with **Previous** and **Next**, or paste a task ID under **Track by task ID**.

Each row shows the task's title or ID, its state, how long ago it changed and, in quotes, the first line of what the agent last said. That text comes from the agent and is shown as plain text.
**Track** stores that one task and starts following it; the row then says **Tracked** and **Open** takes you to the task. Browsing alone stores nothing: a task you never track does not appear in **Work** or on **Home**.

You need access to the whole agent to browse or track (an administrator, or an `operate` grant that is not limited to one skill). If you do not have it, or task discovery is off for the agent, the page says so. A **Context ID** is looked up when you stop typing.
If the agent stops answering while you work here, a notice with **Check now** appears above the list; the list and what you typed stay.
An agent that cannot list tasks shows "This agent does not support listing tasks"; you can still track a task by its ID.

**Add agent** opens the "Connect an agent" dialog (so does `/agents?connect=1`, which Home's first step links to). Only administrators see it. After **Connect agent**, the console opens a new chat with that agent, or its page when it cannot be used yet. The full procedure is in [Connect an agent](connect-an-agent.md).

## Chat

### Start or continue a conversation

**New chat** (in the sidebar, and at the top of **Work**) opens the chat page. **Start a chat** lists the agents you may send to, each with what its card says about it. One that Taskbay cannot use now says why, for example **Not supported**, and opens its agent page. **Recent conversations** is below. If you have no agents, an administrator sees **Add an agent**. Chats belong to **Work**: the sidebar keeps **Work** selected while a chat is open, and on a phone the back button returns to it.

A conversation is the set of tasks and messages that share one agent, tenant and A2A `contextId`. One conversation can hold many tasks. It is not stored as its own record. The console groups the tasks you can read when it loads them. Each recent conversation shows its title (the start of the first message you sent), the agent, the task count, how long ago it changed and the state of its latest task.

To continue a conversation, open it from **Recent conversations**, from **Open in chat** on a task, or from **Open chat** on [How tasks connect](#how-tasks-connect). Its URL starts with `/chat/c-`, and you can bookmark it.

The chat header shows the title of the conversation, the agent and the latest task state, and on a computer the `contextId` (once the agent has replied). The browser tab carries the same title. It has three buttons:

- **Options** opens per-request settings (below).
- **{ } Wire** opens the **Wire** panel, which is closed until you ask for it. It lists the A2A requests and events of this browser session, step by step, and says for each whether it came from you, the agent or Taskbay itself. A request is shown as composed: Taskbay adds the settings and credentials of the connection before it sends. Select a row to see its JSON. The panel is a diagnostic view of what this tab saw. It is not the stored record and is empty after a reload.
- **New conversation** (the pencil) starts a new, empty chat with the same agent.

### Send a message

Type in the box and press Enter, or choose **Send**. Shift+Enter adds a new line. **Text as** switches between **Text** (`text/plain`) and **Markdown** (`text/markdown`). A star marks the type the agent prefers. If the agent's card has an example for a skill, the empty chat shows it as a button that fills the box.

Choose **+** (**Add a part**) to add more parts to the same message:

| Menu item | What it sends |
| --- | --- |
| **Upload file** | The file's bytes, base64-encoded, with its name and media type. You can pick several files. |
| **Add file URL** | A URL reference. The console does not fetch it. The agent may. **Media type** follows the ending of the address, and you can correct it. |
| **Add structured data** | A JSON value. It must parse, or you see "Invalid JSON: …". |

Escape closes the menu. Each added part shows as a chip you can remove before sending. On a computer the line beside **Text as** says which media types the agent's card accepts. A part outside that list turns amber and says "not in card". The console still sends it, and the agent may reject it.

The whole request, including base64 files, must stay under 16 MB. Larger requests fail with "Request body exceeds the 16 MB limit."

### Pick which task a message goes to

When the conversation has unfinished tasks, a **Send to** row appears above the box. It names each task by its title and state, the newest first. The default is the newest task waiting for input or authorization, otherwise the newest unfinished task. **New task** sends inside the same conversation without a task ID, so the agent can open a new task or just reply. Tasks of a skill you may not send to are left out, and so is **New task** when the conversation has one, because that needs access to the whole agent.

If you may operate only some skills of an agent, a **Skill** picker with exactly those appears for new tasks, also when you can read more, and each new task starts a new conversation context. See [skill routing](../reference/extensions/skill-routing.md).

### Sending more input to a running task

You can send a message to a task that is still working (state `SUBMITTED` or `WORKING`). The hint in the box reads "Send more input to the running task. The agent decides whether to use it." Taskbay delivers the message. A2A has no live steering, so what the agent does with it is the agent's choice.

Under your message a small label says what Taskbay can tell:

| Label | What it means | What it does not mean |
| --- | --- | --- |
| **Delivered** | The agent accepted the message and has shown nothing new since (no new message, artifact or state change). | That the agent read it or will use it. |
| **Agent responded** | The agent accepted the message and later sent a message, an artifact or a status update. | That the response is about your message. |
| **Agent refused: …** | The agent answered with an error. The reason is one of a few fixed phrases (for example "input not accepted"), never the agent's own text. | That the task stopped or changed. The agent did not act on the message, so sending again is safe. It may have kept it. |
| **Not sent: an approval opened first** / **Not sent: something else was asked first** (an approved text) / **Not sent: the answer to the message before it was lost** / **Not sent: the sender lost access to this agent** | Taskbay held the message back before it left. | That the agent saw it. It did not. |
| **Waiting for a response** | The request is still on its way to the agent. After 60 seconds in your browser it reads **No response yet**. | That anything failed. |
| **Not sure it arrived** | The connection failed after the request left Taskbay. Taskbay never resends on its own. | That the agent did not get it. Check the task before sending again. |

A message the agent refused, one Taskbay held back or one it cannot confirm never reached the task, so it is shown here with its text but is not part of the task's messages. Only text is shown for those. Answering a task that is waiting for input is an ordinary reply and gets no label. The label is worked out when the page loads from the command and what the agent has sent since, so it is the same after a restart. It is not shown in the Tasks list.

### Stop and restart with this instruction

To change direction, choose **Stop and restart with this** under a message you sent to a task that has not finished. A dialog lists two steps and runs them one after the other:

1. Cancel the task. The agent decides whether it stops.
2. Start a new task in this conversation with the same message, referencing the old one (`referenceTaskIds`). The old task then lists it under related tasks.

Step 2 runs only after the old task reads back as canceled. If the agent says the task can no longer be canceled and it has in fact finished, step 2 runs too. Partial work may or may not be kept; Taskbay cannot tell. The button is there only for people with **operate** access to the whole agent: with access to one skill, a new task cannot join the conversation.

| What happens | What you see |
| --- | --- |
| The agent refuses the cancel, or Taskbay cannot tell whether it did | The error for that failure, "The new task was not started and nothing else changed.", and **Send as extra input instead**, which sends the message to the running task. |
| The cancel worked but the agent refused the new task, or dispatch failed before sending | "The old task was canceled, but the new task was not started." and **Try step 2 again**, which sends a new attempt for step 2 only. |
| Taskbay cannot confirm whether the new task started | **Check step 2 again** checks the same durable command. It does not create a new send. |
| An attached file cannot be read or the restored input is too large | An error before cancellation; the old task keeps running. |
| Another task in the conversation waits for an approval | The button is disabled and says so, also in a dialog that is already open. The conversation would refuse the new task after this one was canceled. An approval of the task itself does not matter, because canceling the task ends it. |
| You click again while a step is running | The same attempt is used; a second click cannot create a second cancel or new task. |

Both steps are ordinary commands and show on the **Wire** panel. Text, structured data, external file URLs and stored inline attachments are carried to the new task. Taskbay reads stored files through your current artifact permissions and restores their original bytes before canceling; private console URLs are never sent as file references. The message to restart can be one that the agent refused, since its text is still shown.

### Answer an agent that needs you

When a task is waiting, the agent's message has a coloured border and a label:

- **INPUT_REQUIRED**: the agent asked a question. Reply in the box. If the agent attached a list of `options` or `choices`, they show as buttons that send the chosen text. The hint in the box says what there is to answer with: options, a form, the agent's controls, or a plain reply.
- **AUTH_REQUIRED**: the agent needs an authorization the console cannot supply. The bubble says so: give the agent the access it asks for, then reply here so it can go on. Taskbay cannot sign in for it or pass on a password. In lists this state reads **Auth required**.

If the agent advertises the structured-form extension and sends a form, the bubble shows the form. Fill in the fields (required fields have a star) and choose the agent's submit button. The console checks the values first and shows an error under each invalid field. The values go to the agent as one JSON data part. A form that was already answered, or no longer applies, shows in words, and your answer shows as a list of the fields and what you entered. **Show the request as sent** and **Show the answer as sent** open the exact payload. If the agent's card defines a start form, a **Start with a form:** section appears above the box while **New task** is selected.

A button, a form or a control always answers the task that asked, whatever is chosen under **Send to**.

![A chat waiting on the sample agent's deploy form](../images/chat.png)

Agents that advertise A2UI can draw a small interface under their messages. Pressing one of its buttons sends your input to the agent. What is and is not rendered is in [Rich content](../concepts/rich-content.md).

When the agent asks for an approval, its message says "Asked for approval:" with the title and risk; **Show the request as sent** expands the exact payload. Under the task, a **Needs your approval** card shows the title, risk, summary and expiry while the approval is open. **Approve…** opens a confirmation that shows exactly what will be sent; **Approve and send** sends it once. **Review or reject** opens the full approval page for every other outcome. The approval is also on **Home**. See [Approvals and ownership](approvals-and-ownership.md).

Once it is decided, a line above the box says what became of it, with **Open approval**:

- "The approved answer is on its way to the agent." You can write as well, but only if you have something to add: the agent gets the approved text by itself, usually within a second or two.
- The approval was rejected, expired or sent back, or the approved text could not be delivered. The agent still waits, and your reply answers it.
- Taskbay can't tell whether the approved answer arrived. Check the task before you answer.

### When you cannot send

A notice takes the place of the message box when the server would refuse a message from you. What you had typed is kept and comes back with the box. Buttons, forms and the agent's controls above are shown but cannot be used.

| Notice | Why | Ways on |
| --- | --- | --- |
| This conversation is waiting for an approval | An approval is open for a task in it, and that holds the whole conversation, for everyone. | **Review approval** if you may decide it. Otherwise the notice says why someone else must, and **Open approval** leads to it. **New conversation** is always possible. |
| Someone else must answer the agent | The agent asked for an approval and did not get one: it was rejected, expired, replaced or sent back, or the approved answer is not known to have reached the agent. You had a part in this work. | **Propose a reply** opens a request that someone else approves. **Open approval** shows what happened, and is where to submit a new version of a request that was sent back. **Cancel task**, or **New conversation**. When several tasks wait like this, the notice is about one of them and says how many others there are. |
| Nobody is left who may answer the agent | The same, but everyone who may operate the agent had a part in the work. So nobody could approve a proposal either, and none is offered. | **Cancel task** and **New conversation**. Or an administrator gives somebody else access to the agent. |
| The agent's answer to your last message was lost | The connection broke after your message left, so the agent may have asked for an approval. | If your message went to a task, Taskbay reads that task again, and you can go on here, usually within a minute. Otherwise do not count on waiting, and the notice says what helps: choose **New conversation**, or ask someone else who can work with the agent to write here. |
| You can read here, but not send | You have no **operate** access to the agent, or to the skill of the tasks here. | Ask an administrator for a grant. |
| Taskbay cannot talk to this agent | Its card offers nothing Taskbay can use. | See the agent page. |
| This agent is no longer available | It was removed, or you lost access to it. | You can still read the conversation. |

The rules behind the first four are in [Approvals and ownership](approvals-and-ownership.md).

### What you see while a task runs

Messages from people sit on the right in a soft blue bubble under the name of the person who sent them. **You** is only ever you. A text that was sent by an approval carries the name of the approver and **by approval**, which opens the approval. **Unknown sender** marks a message Taskbay cannot link to anyone, for example one that another system sent. The agent's messages, progress, activity and results sit on the left under the agent's name and avatar. The label appears when the speaker changes, so a run of messages from one sender shares one label.

Each task has a task card with its title, state, the start of its task ID and context ID, and a step list (for example submitted, working, input required, completed). A new chat becomes its conversation as soon as Taskbay receives the first saved task snapshot, so progress and activity stay visible while a streaming agent works.

While the agent works, its status updates fold into one **Progress** log under the task card. It is open while the task runs and folded once it finishes. Text updates read as lines. Structured parts appear as one-line steps that open to the full JSON, with a raw view. Each step shows what it is (tool call, result, code, code output, reasoning, error or data), the tool name or best title, the call id when there is one, and a short preview such as `path: "/kb"`. Tool calls and results are recognized from Google ADK (`adk_type`), OpenAI, Anthropic, LangChain / LangGraph, Vercel AI SDK and MCP shapes as well as plain `{ id, name, args | response }` envelopes; a result that only carries its call id is named after the call. Failed results and errors are shown in red, reasoning opens to its text, and any other JSON is summarized by its title, id and first fields (or as a list or table with its size). Nothing an agent sends is skipped: a shape Taskbay does not recognize still gets a row and its full JSON.

Long content is folded rather than cut: a long message, result or update shows its first lines with **Show all N lines**, a file inside a tool result keeps its line breaks, and big JSON lists and tables show the first 100 entries with **Show more**. When a sub-agent other than the agent wrote an update (Google ADK `adk_author`), its name appears above that update. Tool calls, results and reasoning sent outside status updates fold into a separate **Activity** log.

When the agent stops working, to ask you something or because the task ended, its last message is the agent speaking to you and stays in the conversation: an **Input required** question with its quick replies or form, the final reply, or the reason a task failed or was rejected. The reply can arrive in any of the ways A2A allows: a direct message, the task history, a status message or a standalone message in the task. Two exceptions keep the conversation clean: a status update the agent sent while still working ("Summarizing…") stays in Progress when a result follows it, and a last message that only repeats a finished text result is shown once. Artifacts appear as a highlighted **Result** card below the task, so the outcome stands out from the progress. A text result reads as prose (Markdown is formatted); other result parts render as tables, trees, media or download cards, following the rules in [Rich content](../concepts/rich-content.md).

### Load the agent's own history

The conversation shows what Taskbay received: every message that reached it by a send, a stream, a push notification or a read of the task. An agent may also keep a history that Taskbay never saw, for example for a task another system started or messages from before Taskbay followed the task. To see it, choose **Load agent history** at the top of the task's part of the conversation.

- Taskbay asks the agent for up to 50 of its most recent history messages once, and stores the answer like any other read of the task. Messages Taskbay already has are not repeated or relabelled.
- New messages appear below, under **History the agent returned**, with the note "The agent chooses what history to keep. It may be incomplete." What Taskbay received stays above, under **What Taskbay received**. The task page marks them "from the agent's history" in its **History** card.
- Loading again adds nothing unless the agent has more. The button is not shown for a direct message (no task on the agent), and it needs the **operate** permission on the task's agent (and skill).

When it fails, the message says why: "The agent no longer knows this task" when the agent has forgotten it (nothing changes), "The task changed while its history was loading" (try again), "The agent could not be reached", or "Too many requests" after six loads for one task in a minute (wait a minute). The API is in [HTTP API](../reference/http-api.md#post-apitaskstaskidhistoryrefresh).

### Change the content view

Text can be viewed another way without changing it. Ordinary sentences carry no controls. When text has another useful view, small controls appear under it:

- **Format as Markdown** (or JSON, CSV) when the text looks like that format, and **Plain text** to go back. An agent's Markdown and JSON are formatted from the start, even when the agent labelled them wrongly (for example JSON sent as `text/plain` or `text/html`); your own messages are shown the way you sent them.
- **Preview HTML** for HTML that was declared or detected. HTML is never rendered by default: the text view shows its source in a contained code block.
- **⋯** opens a menu with the type the sender declared ("Sent as text/plain") and every view: Auto, Text, Markdown, JSON (when valid), CSV (when applicable) and **Sanitized HTML**.

**Preview HTML** opens an isolated iframe in a dialog on desktop or a sheet on phones. Inline sanitized HTML strips styles; the rich preview retains CSS inside the iframe. Neither view runs scripts or loads remote resources; links, forms and embedded active content are removed. Viewing choices are local to that message and reset when it is remounted. They never edit the stored content, its media type, or anything sent to an agent.

**Cancel** on the task card appears while the task is active. It opens **Cancel this task and related tasks**, with only the current task selected. Confirming sends the selected cancel requests. A toast reports how many tasks were canceled. The agent decides whether it can cancel.

### Per-request options

**Options** shows the A2A send configuration for this chat:

| Option | Effect |
| --- | --- |
| **Return immediately** (`returnImmediately`) | Ask the agent to return the task as soon as it exists instead of waiting. On by default. Agents whose card advertises streaming always start with it on; otherwise it starts from your **Settings** value. Taskbay then follows active tasks over the agent's stream, or by polling about every 15 seconds if the agent does not stream. |
| **History length** (`historyLength`) | How many history messages the agent returns. Empty means no limit. Starts from your **Settings** value. |
| **Accepted answers** (`acceptedOutputModes`) | Media types you accept. Starts from the agent card's output modes, or your **Settings** defaults if the card declares none. A star marks modes the card declares. |
| **Tenant** (`tenant`) | Shown only when the agent card declares more than one tenant. Picks the tenant for a **new** conversation (it starts on the card's default). An existing conversation shows its own tenant and cannot change it. |
| **Build on earlier tasks** (`referenceTaskIds`) | Earlier tasks in this conversation that the next message builds on, by title. Cleared after each send. |

These options stay for the chat you have open. They are not saved.

### When a send or cancel fails

A failed send or cancel stays on screen as a notice under the conversation (or at the top of the task page) until you act on it. What it says depends on what the agent
answered, not on the agent's own wording:

| Notice | What happened | What to do |
| --- | --- | --- |
| The agent no longer knows this task. Start a new one. | The agent answered "task not found". | Start a new task. |
| This task can no longer be canceled. Its current state is shown above. | The agent refused the cancel; Taskbay read the task again to show its real state. | Nothing; the task has moved on. |
| This agent does not support that action. | The agent does not support the operation. | Use another route (for example reply instead of cancel), or another agent. |
| The agent does not accept that kind of content. Try text, or another file type. | The agent rejected the media type of a part. | Send text, or another file type. |
| The agent needs an extension Taskbay does not support. See the agent page. / The agent does not support this protocol version. See the agent page. | The agent requires something Taskbay cannot do. | Read the [required extensions](connect-an-agent.md#required-extensions) section. |
| The agent rejected the request as malformed. | The agent could not parse what was sent. | Try again with simpler content; report it if it repeats. |
| This task is finished. Start a new task in the same conversation. | You sent to, or canceled, a task that already ended. | Choose **Start new task**: the same message is sent as a new task in this conversation. |
| Not sent. An approval was open in this conversation. | It was open when you sent the message, or opened while the message waited to be sent. | Choose **Open approval** where it is offered. When nothing is in the way any more, **Try again** appears beside it. |
| Not sent. The agent asked for an approval and still waited for an answer. You had a part in this work, so someone else had to answer. | See [When you cannot send](#when-you-cannot-send). | Propose a reply, or let someone else answer. **Try again** appears once you may send again. |
| Not sent. The agent's answer to your message before this one was lost, so it may have asked for an approval. … | See [When you cannot send](#when-you-cannot-send). | The notice says what helps: trying again in a minute, or a new conversation, or someone else who writes there. |
| Not sent. The sender no longer has access to this agent. | The grant or the account of the sender was removed while the message waited. | Ask an administrator. |
| The request could not be sent to the agent. Check the connection and try again. | Discovery or another pre-dispatch check failed; no send reached the agent. | Check the agent connection, then choose **Try again** under the message. |
| Taskbay can't tell whether the agent received this. It will not resend automatically. Check the task before trying again. | The request left Taskbay and then the connection failed or the agent answered in a way that does not say it refused. | Open the task, check its state, and send again only if the agent did nothing. |

A refusal by the agent means it did nothing, so sending again is safe. Anything else shows the message Taskbay has, as plain text.

A message whose send failed stays in the conversation, dashed and marked **Not sent**, so you never lose what you typed. **Try again** sends it once more to the same task, and appears only when the agent certainly never received it (the request could not be sent, the agent could not be reached, or an approval was in the way and no longer is). It never appears when Taskbay can't tell whether the agent received the message.

## Identifiers

Chat, task pages, approvals and the task browser show IDs. Each one is labeled with what it is, shortened to its start and end, and has a **copy** icon that copies the whole value. Select an ID's name (or hover it) to open a card with what it is, the protocol field it comes from, whether the A2A protocol defines it or only Taskbay keeps it, the full value, and who creates it. The copy icon shows a check and a "copied" notice; it also works when the console is served over plain HTTP, where browsers hide the clipboard API.

| Label | Field | Who creates it, and what it is for |
| --- | --- | --- |
| **Task ID** | `taskId` | The agent's ID for one unit of work, created when it starts a new task. Use it to find the task in the agent's own logs. |
| **Context ID** | `contextId` | Groups related tasks and messages into one conversation. The agent creates it with the first task; later messages send it to continue. A new chat shows "New conversation" until the agent replies. |
| **Message ID** | `messageId` | Identifies one message. Whoever sends a message creates its ID: Taskbay for yours, the agent for its replies. Shown on each message in a task's **History**. |
| **Artifact ID** | `artifactId` | Identifies one output of a task, such as a file. Unique within its task only. |
| **Referenced task** | `referenceTaskIds` | An earlier task a message told the agent to use as context. |
| **Call ID** | | The agent's ID for a tool call or its result, shown on **Activity** steps, used to pair a call with its result. |
| **Taskbay ID** | `localId` | Taskbay's own ID for a stored task, used in console links. Not an A2A ID; the agent never sees it. |
| **Approval ID**, **Command ID**, **Digest** | | Taskbay's own records: an approval request, one request Taskbay sent to an agent, and a SHA-256 fingerprint of exact content. |

On a task page the **Identifiers** panel lists every ID in full with this explanation. Values longer than 100 characters fold to three lines with **Show all**, so an unusually long ID cannot take over the panel; the copy icon always copies all of it. On a phone the copy icons are larger touch targets, and the explanation opens on tap. In the rows of **Work** the ID is shortened and not copyable, because the whole row is a link. Open the task to copy.

## Work

**Work** (URL `/tasks`) lists the tasks you can read, most recently updated first, 50 per page, with **Previous**, **Refresh** and **Next**. Filters: **All**, **Active**, **Needs you**, **Done**, **Mine**, **Overdue**, **Unassigned** and **Discovered** (tasks another system started that someone tracked, or that were found automatically). Each row shows the title, state, agent, last change and shortened task ID, and the assignee, the due time and "escalated" when they apply. The header has **Find** (find tasks another system started; see [Browse an agent's tasks](#browse-an-agents-tasks)) and, on a phone, **New chat**. Under the filters, **See how tasks connect across conversations** opens [How tasks connect](#how-tasks-connect).

A task another system started carries a **Discovered** tag in the list. Its page opens with a note, "Started outside Taskbay", saying who tracked it and when; **Dismiss** hides the note on this browser. In chat the conversation shows the same tag, and, since no person wrote the first message, is named after the task. You answer, steer and cancel it exactly like a task you started.

A task has the same name on every screen: its title, else the first thing a person wrote to it, else "Task" and the first 8 characters of its task ID. It is never named after what the agent says or after the agent.

An agent can hold several tasks in one context. When the task you open has company, its page shows **Other tasks in this context** (up to 20, newest first, only those you may read), each a link with its state. **Show all in Work** opens the Work list narrowed to that context, with a **Context: <first 8 characters>** chip above the list; select the chip to remove the narrowing. The narrowing stays while you open tasks from the list. A task without a context has no such section.

### Related tasks

A task page shows **Related tasks** when a message on that task refers to another stored task, or another task refers to it. **References** lists tasks this one mentions; **Referenced by** lists tasks that mention it. Each row links to the task and shows its title, agent and current state. A restart that references the old task appears in both directions.

These links come from `referenceTaskIds` on user or agent messages. They do not imply a parent, execution order, shared context, or automatic cancellation. References resolve only within the same agent and tenant in your organization. Unknown IDs are ignored, and Taskbay does not fetch or track tasks just because a message references them. If the task becomes known later, a subsequent projection or rebuild can resolve it.

You see only tasks you may read; an empty group is hidden, and the entire section is hidden when neither group has readable tasks. Removing an agent from the catalog disables it and keeps its task history and links. Links use stored task state and do not need a live connection to the agent.

Choose **Cancel this and related** to open **Cancel this task and related tasks** with every eligible task selected. Opening it from **Cancel task** or chat's **Cancel** selects only the current task. Check or uncheck tasks before confirming **Cancel N tasks**. Finished tasks and tasks you can read but cannot operate are disabled, with a reason.

Taskbay sends one cancel request at a time, with a separate idempotency key for each task. Each row shows **Canceled**, a refusal such as **Agent refused: not cancelable**, or **Failed**, with the same failure explanation used for other commands. A refusal or failure does not stop the remaining selected tasks. Cancellation is a request: the agent may refuse it, and Taskbay does not promise that partial work is kept.

Keep the dialog open until the run finishes. Closing or reloading the browser stops submitting further selections; already accepted commands continue. Reopening reads current permissions and states, so finished tasks cannot be selected again. After an uncertain result, check the task before requesting another cancel. The completed dialog saves a counts-only summary in the audit trail. If saving fails, **Save summary again** retries only the summary, using the same run ID.

Open a task to see its detail page. The header shows the title, state, full task ID, context ID and agent. If the task waits for something, a notice under the header says so: **Waiting for your approval** or **Waiting for your input** when it is your turn, else who or what it waits for. After an approval that was not given, it says what became of it. **Approved** means that an approved answer is on its way to the agent. Its buttons open the approval or the chat; where someone else must answer because you had a part in the work, **Propose a reply** opens a request that someone else approves. The buttons above it are:

- **Open in chat** opens the conversation the task belongs to.
- **Refresh** reloads the task.
- **Subscribe** asks the server for the task's latest state from the agent's stream (A2A `SubscribeToTask`). It is shown only while the task is active, to people who may send to the agent, and works when the agent supports it.
- **Cancel task** opens **Cancel this task and related tasks**, with only the current task selected. It is shown only while the task is active, to people who may send to the agent.

The cards are:

| Card | Shows |
| --- | --- |
| **Ownership** | Assignee, due time, escalation, recent ownership events. See [Approvals and ownership](approvals-and-ownership.md#own-a-task). |
| **Status timeline** | Each state the task passed through, with its date and time |
| **History** | Messages in order, each with the name of its sender. "You" is only you, and an approved text names its approver and links to the approval. "Unknown sender" means that Taskbay cannot link the message to anyone. Forms, answers and approval requests are shown in words, with the exact data one click away. |
| **Artifacts** | Each artifact's name and media type. **Download** appears for files the server archived. "No artifacts yet." otherwise. |
| **Approvals** | Approvals for this task, and **Request approval** while the task is active, if you may send to the agent and it is not waiting for a decision on its own request |
| **Internal notes** | Team notes, never sent to the agent |
| **Audit trail** | The latest 8 entries for this task, and **View the full trail** |
| **Related tasks** | **References** and **Referenced by**, with links and state for tasks you may read. Hidden when empty. |
| **Identifiers** | `localId` (the console's own ID, used in URLs), `taskId`, `tenant`, `contextId`, the number of messages (`messageIds`), the artifact IDs, and any `referenceTaskIds`. A reference links to the other task when the console knows it. |

The remote IDs come from the agent and are for diagnosis. The console uses `localId` for links and permission checks. See [Durable tasks](../concepts/durable-tasks.md#identity-of-remote-ids).

![A completed task, with its history and the audit trail of the approval that released it](../images/tasks.png)

## How tasks connect

**How tasks connect** (URL `/flows`, opened from **Work**) is a read-only picture of one conversation. It does not define, run or schedule workflows.

It shows conversations that contain at least one task. With several, **Conversation** lets you pick one: those with several tasks come first in the list. The default is the conversation with the most tasks. For the chosen conversation it shows:

- the context ID and **Open chat**,
- a **Conversation agent** box naming the agent,
- one card per task. A task that lists other tasks of the same conversation in its `referenceTaskIds` sits in a second column and names them under **Builds on**.

The arrows are only a layout. They show references the agent or you set, not an execution order the console enforces. References to tasks outside the conversation are not drawn. Each card links to its task. The console has no link between tasks of different agents yet.

![Three tasks of one conversation; the third builds on the first two](../images/flows.png)

## Home list and Notifications

The **Home** list (the inbox) gathers tasks waiting for a person and open approvals in one list. Approving, claiming, assigning and escalation are covered in [Approvals and ownership](approvals-and-ownership.md).

![Home open on a pending high-risk approval](../images/approval.png)

**Notifications** lists your own notifications, newest first, 30 at a time, with **All** and **Unread** tabs, **Mark all read** and **Show older notifications**. Unread items have a dot. Items that ask you to do something, such as a new approval or a task waiting for input, carry a **To do** tag, and **Done** once it is done, by you or by someone else. Opening one marks it read and goes to the task or approval. Read marks are stored on the server, so they follow you across browsers. What triggers a notification, and the optional webhook, are in [Notifications](notifications.md).

## Audit

**Audit trail** is the organization-wide audit trail. It is a page of **Administration** (`/admin/audit`), so the Administration pages stay in view. An administrator who opens `/audit` is sent there; a non-admin who opens it sees "Administrators only". `/audit?taskId=…` is a single task's trail, reached from **View the full trail** on a task page.

The trail is read-only and newest first, 25 entries at a time with **Show older entries**. Each entry is one sentence that names the people, agent, team or permission it is about ("You approved …", "Alice gave the team “Ops” read access to Deployer"), a time, and in the organization-wide trail a link to the task. "Taskbay" is Taskbay itself, for example when an approval expires or a message is held back. A text that Taskbay sent because someone approved it reads "Text sent to … by Alice's approval". Entries of older releases may say less, for example "changed the role of someone". **Details** expands the exact facts: revision and digest, proposed or sent content, rationale, risk, expiry, delivery, message and command ID, and whether the person came through the console, AG-UI or a chat (**Via**), for a chat with the **Outside account**. Note text is never shown, only that a note was added.

![The audit trail after an approval was requested and approved](../images/audit.png)

Filters:

- Group tabs: **All**, **Approvals**, **Ownership & notes**, **Messages sent** and **Access & identity**.
- **From** and **To** limit the time range.

**Export CSV** downloads up to 200 rows of the current filter as `audit-trail.csv`. It is for administrators only.

Anyone who can read a task can see that task's trail through **View the full trail** on the task page. That view is titled "Task audit trail", has **Back to task**, and offers every tab except **Access & identity** to non-admins.

## Settings

**Settings** holds only your own choices. Organization-wide settings are under [Administration](#administration-administrators-only).

**Notifications** is there when the operator allows Slack or email. You link your own account or address with a code, choose what you get there, and set quiet hours. These choices are stored on the server, so they hold in every browser. See [Get them in Slack or by email](notifications.md#get-them-in-slack-or-by-email).

**Request defaults** and **Extensions** are stored in your browser's local storage (key `agent-taskbay.settings`). They apply only to chats you open in this browser. They are not saved on the server, not shared with other people, and not recorded in the audit trail. Every role can change them. Push from agents into Taskbay is not a personal setting: an administrator sets it on the server; see [Receive push callbacks from agents](agent-push-callbacks.md).

| Card | Setting | Effect |
| --- | --- | --- |
| **Request defaults** | **Plain text**, **Markdown**, **Structured data**, **PDF files** | The `acceptedOutputModes` used when an agent card declares none. The first three are on by default. |
| | **Return immediately** | Default for agents that do not advertise streaming. Streaming-capable agents start with the option on; the per-chat switch overrides it. On by default. |
| | **History length** | Default for the chat option `historyLength`. Empty means no limit. |
| **Extensions** | Extension URIs, **Add**, toggle, **Remove extension** | URIs you activate on every message you send, in addition to the extensions the console activates itself |

Administrators also see a link to **Administration** at the bottom of the page.

## Administration (administrators only)

**Administration** is its own area, with a page for each job. On a computer the pages are listed in groups on the left; on a phone a menu at the top switches between them. Everything here loads from the server and applies to the whole organization. If you are not an administrator the page says "Administrators only" and the server answers 403.

| Page | What an administrator can do |
| --- | --- |
| **Overview** | See the number of people, enabled teams, grants in effect and agents, each leading to its page, and what each role means. |
| **People** | See everyone with their role, their teams and the agents they can reach, and why (through everyone, a team or a direct grant; more than four fold behind **Show all**). If somebody [linked an account in Slack or an address](notifications.md#get-them-in-slack-or-by-email), it stands there too, and you can **Remove** it. With OIDC sign-in you can also **Add person** (name, their ID at the sign-in provider, role), change a role (the page asks first), **Deactivate** (they are signed out now, and their linked accounts are removed; history stays) and **Reactivate**. You cannot add, change or deactivate yourself, and nobody can take away the last administrator who can sign in. In local development mode there is only the built-in administrator, so the page says so and offers no controls. See [Sign in and roles](sign-in-and-roles.md). |
| **Teams** | **Create team**, **Add** or remove a member (the page asks first), **Disable** a team, and **Enable** it again from the list of disabled teams. See [Give people access to agents and skills](teams-and-grants.md). |
| **Agent access** | **Grant access** (to everyone, a person or a team, for a whole agent or one skill, with Read or Read and operate), **Revoke** a grant (the page asks first), see which grants are paused and why, and see whether each agent has a credential and its kind ("configured", "revoked" or "none"). Secrets are set with a CLI on the server and never shown. See [Agent credentials](agent-credentials.md). |
| **Policies** | **Escalation**: add a rule (**Applies to**, **Escalate to**, **Save rule**) and **Turn off** or **Turn on** a rule; see [Approvals and ownership](approvals-and-ownership.md#escalation). |
| **Audit trail** | The organization-wide [audit trail](#audit). |
| **Channels** | One line for each way to tell people outside Taskbay that the operator allows, with its state. Each has a page to set it up, **Check now**, **Turn off** and **Forget**, with what waits and what was not sent. Secrets are typed here and never shown again. See [Look after a channel](notifications.md#look-after-a-channel). |

## When it fails

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| "This action is not permitted." when sending, cancelling or adding an agent | Your role or grants do not allow it. Viewers never send. | Ask an administrator for an "operate" grant or a different role |
| The message box is greyed out | The agent's card is still loading. The console waits for it because extensions depend on it. | Wait. If it stays disabled, check the agent on **Agents**. |
| "Durable task stream unavailable; query task or command status before retrying." | The live view broke before the command finished (a failed, refused or uncertain command shows its own notice; see [When a send or cancel fails](#when-a-send-or-cancel-fails)) | Open the task under **Work** and check its state before sending again. The console never resends on its own. See [Durable tasks](../concepts/durable-tasks.md#uncertain-outcomes). |
| "Request body exceeds the 16 MB limit." | Attached files are too large once base64-encoded | Send smaller files, or a URL part |
| "Enter a full URL, including https://" | The file URL is not a full URL | Include the scheme |
| "Invalid JSON: …" | The structured data part does not parse | Fix the JSON |
| A form shows as raw data | The agent does not advertise the extension, the form is outside the supported subset, or it was already answered | See [Rich content](../concepts/rich-content.md#when-it-fails) |
| "Conversation not found" / "This conversation is unavailable in the current organization." | The link is from another organization, or you lost read access | Open the chat from **Recent conversations**, or ask for a grant |
| "Task not found" | The task does not exist or you cannot read it. The server answers 404 rather than 403. | Ask an administrator for a grant |
| "The task could not be loaded", or the same about an approval, an agent or the audit trail | The server did not answer, or something went wrong there. It does not mean that the item is gone. | Choose **Try again**. If it keeps happening, tell your administrator: the cause is in the server log. |
| "Your session ended." at the top of the screen | You were signed out: the session ran out, or an administrator changed your access | Copy anything you typed and have not sent, then choose **Sign in again**. You come back to the same screen. If you sign in again in another tab, the message goes away by itself. |
| "This screen could not be loaded" | The connection was interrupted, or the console was updated while this tab was open. | Choose **Try again**, which loads the page again. |
| "This screen stopped working" | The screen could not be drawn. Nothing on the server changed. | Choose **Try again**. If it keeps happening, tell your administrator, with the reference if one is shown. |
| "Your tasks may be out of date." at the top of the screen | The browser could not load tasks from the server | Check the server is running. The console retries on the next live-update signal (about every 15 seconds), or about every 5–7 seconds while the live-update stream is down. |
| "Administrators only" on **Audit trail** | You are not an administrator | Open a task and use **View the full trail** |
| **Administration** missing from the sidebar, or "Administrators only" | You are not an administrator | Ask an administrator |
| "Too many requests. Try again shortly." | Per-person rate limit | Wait a minute |

More symptoms are in [Troubleshooting](../operations/troubleshooting.md).

## Limits

- Console labels, layouts and URLs are not part of the stable interface and can change in any release.
- These screens are not covered by browser end-to-end tests. The structured-form and A2UI renderers have component tests, and the routes behind the screens are exercised by `npm run test:http`.
- Conversations and **How tasks connect** are built in your browser from the tasks it loads. The browser loads every task you can read, so very large task lists make them slow.
- The **{ } Wire** panel and the chat options are per tab and are lost on reload.
- Browser-stored settings do not follow you to another browser or device.
- The UI hides some controls by role but not all. The server enforces every permission.
- No free-text search over tasks or conversations, and no saved views ([#5](https://github.com/allsrc/agent-taskbay/issues/5)).

## Related

- [Quickstart](../quickstart.md): run the console and send a first task.
- [Approvals and ownership](approvals-and-ownership.md): the Inbox, approvals, claiming and escalation.
- [Notifications](notifications.md): what triggers a notification and the webhook.
- [Rich content](../concepts/rich-content.md): how messages, files, forms and A2UI render.
- [Give people access to agents and skills](teams-and-grants.md): teams and grants in **Administration**.
