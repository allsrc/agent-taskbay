# Approvals and ownership

> Who this is for: operators, reviewers and administrators who use the console day to day. At the end you can find work that needs you, decide an approval, take ownership of a task, set a due time, and configure where overdue work goes.

Agents ask people for things: input, approval, or just attention. The console turns those into items in one inbox. Approvals are decisions on an exact piece of content. Ownership says who is responsible for a task, independent of what the agent's task state is.

## Before you start

- You need the **operator** or **admin** role, and, for operators, an "operate" grant for the agent. Viewers can read but cannot decide, claim, assign or write notes. Administrators have access to every agent. See [Sign in and roles](sign-in-and-roles.md).
- If you are trying this locally, the [Quickstart](../quickstart.md) gives you an agent that opens an approval.

## Find work: the Inbox

**Home** lists tasks and approvals you may see in one list (its URL is `/inbox`). A badge on the sidebar item shows how many items need you: those you can decide or answer. Pick a view:

| View | Shows |
| --- | --- |
| Needs you (default) | Tasks waiting for input or authorization, and approvals still open |
| Mine | Open tasks assigned to you, and approvals assigned to you |
| Overdue | Open tasks past their due time, and open approvals past their expiry |
| Active | Tasks that are not finished, and open approvals |
| Done | Finished tasks and closed approvals |
| All | Everything you can see |

Filters: **Show** (Everything, Tasks, Approvals) and **Risk** (Any, High, Medium, Low). Each row shows the agent, how long ago it changed, the assignee, an expiry or due time, and "escalated" when it has been escalated. What you may not decide or answer stays in the list in a quieter color, says why (for example "Someone else must decide" when you had a part in the work, or "You can only read this") and is not counted in the badge. A request that a reviewer sent back says "Needs a new version" and counts for everyone who may write one, also for whoever caused the work. The list loads 30 items at a time with **Load more**. Saved views, free-text search and bulk actions do not exist yet ([#5](https://github.com/allsrc/agent-taskbay/issues/5)). To see only approvals, set **Show** to Approvals.

An item opens beside the list, which stays as it is, so you can work through it one by one. An approval has one address, `/approvals/<id>`, wherever you open it from; older links to `/inbox/approvals/<id>` lead there.

## Decide an approval

An approval holds one proposed action: a text message to send to the agent, or a set of values for a form the agent defined. Forms give values and fields names of their own. Where such a name says something else than what is sent, "sent as" follows it with what the agent gets. The action is stored as a numbered **revision** with a content digest. Your decision applies to the revision you saw. If the revision changes while you look, the console refuses the decision and asks you to review the new one. Text you typed for the older revision is not used: the page shows it, so you can copy from it.

You can approve from the chat, on the **Needs your approval** card under the task, or open the approval from the inbox. The chat card offers only **Approve…**; the other outcomes are on the approval page. The page shows the title, risk, who opened it, the expiry, the proposed action with its revision number and a short digest, who started the task or may have (or that nobody knows, for example when it was started outside Taskbay), and a link to the task. If the title, the context or the action has characters that are written from right to left, such as Hebrew or Arabic ones, numbers, arrows and signs beside them can appear in another order than they are sent in: the page and the confirmation then show the text once more in the order in which it is sent. Words are drawn so that you can read them, and they stand one after the other from left to right. The same note appears if so many marks stand on one letter that they can cover other words, and it names the marks that are too many. If you may not decide, the card and the page say why instead of offering it.

Choose one outcome under **Your decision**:

| Outcome | Rationale | What happens |
| --- | --- | --- |
| **Approve…** | Optional | Sends exactly the shown content to the agent, once. A confirmation showing that content appears first; choose **Approve and send**. |
| **Edit…** | Required | Change the text, or the form values (but never the form itself), then **Approve edited version**. This records a new revision and approves it in one step. The edit must differ from the current content. Not always offered, see below. |
| **Request changes** | Required | Returns it to the proposer. Nothing is sent. The page shows your rationale to whoever writes the new version, and a revised proposal puts it back in the queue. |
| **Delegate…** | Required | Hands it to another eligible reviewer. You do not decide it. |
| **Reject** | Optional | Closes it. Nothing is sent. |

Where a rationale is required, the page asks for it before it sends anything. Outcomes that the request does not allow are not shown.

Rules the server enforces. If one keeps you from deciding, the page says so under **Waiting for someone else** and offers only what is left to you:

- **Nobody approves work they caused.** You cannot approve, edit, send back or delegate a request if you opened it, wrote the version under review, started the task, or sent a message that led to the request, also one in the same conversation that named no task. A message of somebody else in between changes nothing. The same goes for the next request if you wrote a version of a text that someone else approved. Administrators are no exception. The notice says which it is, for example "You started this work, so someone else must decide it.", or "You may have started this work" when nobody knows for certain. You can always **reject** such a request. If you opened it yourself, the button reads **Withdraw**.
- **Edit is for people who could write in the conversation.** The new text goes to the whole conversation. If the agent waits there for an approval of other work that you had a part in, or the answer to your last message there was lost, you can approve the text as it is, reject it or request changes, but not edit it. If that begins after you edited the text and before it leaves, it is not sent.
- **Sometimes nobody is left.** If everyone who may operate the agent had a part in the work, the page, the card and the chat say "nobody is left who may approve it". Reject the request or cancel the task and start a new conversation, or have an administrator [give somebody else access](teams-and-grants.md) to the agent. No proposal is offered then, because nobody could approve it. If only the assignment stands in the way, because the assignee can no longer decide it, they name that person instead. Then nobody needs new access: withdraw or reject the request, and let somebody who had a part in the work request the approval again.
- **The conversation waits.** While an approval is open, nobody can send messages to its conversation. Decide it, reject it, cancel the task, or start a new conversation. A message that was still queued when the approval opened is not sent.
- **No approval is not a yes.** If the request ran out, was rejected or sent back, or was not delivered for certain, the people who caused the work cannot answer the agent themselves. Someone else can, or they can propose a reply with **Request approval**. If the request was sent back, submit a revised proposal on the approval's page instead.
- **A lost answer is not a yes either.** If Taskbay did not get the agent's answer to your message, the agent may have asked for an approval. If your message went to a task, you can go on once Taskbay has read that task again, usually within a minute. If it went only to the conversation, do not count on waiting: ask someone else who can work with the agent to write there. You can go on once the agent answered them. You can always start a new conversation.
- **A text answers the question it was written for.** If the agent asks for another approval before the approved text leaves, or if its question is no longer the one that the text was written for, the text is not sent. It makes no difference whether the question changed before you decided or after. Beside what a person proposed, the page shows what the agent asks now, and says when the proposal was not written for that. If it says that the agent also sent data or a file, look at the task before you decide. To answer the new question, use **Edit**: a changed text answers the question that you read on the page. If the proposal fills in a form that the agent does not ask for any more, **Edit** is not offered: reject it and propose again. If the agent asks something else by the time you send your edit, the decision is refused and the page shows the new question. If a text was not sent, you get a notification, and the approval's page says so under **Result**. Decide the newer request, or answer the new question. If the request is closed already, use **Request approval** for what the agent should be told.
- **Assignment.** If an approval is assigned to someone, only that person or an administrator can decide it, and the page tells the administrator who it is assigned to. Anyone who may operate the agent can still reject it, whatever outcomes the request allows. It cannot be assigned or delegated to someone who had a part in the work: they are in the list, marked "had a part in this work", but cannot be chosen.
- **Expiry.** Past its deadline an approval can no longer authorize anything. Open a new request from the task if it is still needed. Approvals opened by the console from a task offer expiry choices of 1 hour, 8 hours, 24 hours or 7 days (the server accepts up to 30 days). Approvals the agent opens are clamped to between 5 minutes and 7 days (default 24 hours).
- **Finished tasks.** If the task finishes first, the approval becomes "Superseded".
- **One live approval per task.** A newer request for the same task replaces the open one. A person's request cannot replace one the agent opened: decide that one first.
- **Idempotent decisions.** Clicking twice, or retrying after a network error, does not decide twice or send twice.

After you approve, the **Result** card shows the delivery state: "Queued to send to the agent", "Sending to the agent", "Delivered to the agent", "Not delivered to the agent", or "Delivery outcome unknown — not resent automatically". The last one means the console could not tell whether the agent received the message. It does not retry, because a retry might repeat the action. Check the task before sending anything again.

Once someone has decided or the request is closed, the page shows the **Decision record** (who, which revision, when, and the rationale). It also says if somebody decided in a chat, for example "by Ben Kaya in Slack", and "No reason given." for a rejection without one. A request with more than one version lists them under **Revisions**. The record says when someone who had a part in the work decided, and that this installation allows it. The **Audit** card links to the task's audit trail. Records are append-only.

### See who was told

If your installation can write to people in Slack or by email, the page has a card **Who was told**. It lists everyone whom Taskbay wrote to about this approval, on which channel and when. You see it if you may operate the agent. Nothing in it changes who may decide: everyone who can review finds the approval in Taskbay.

| It says | Meaning |
| --- | --- |
| "Ben Kaya, Slack, 2:01 PM" | The message went out then. For mail it reads "accepted by the mail server", because nobody knows more than that. |
| "waiting until 7:00 AM (quiet hours)" | This person wants no messages before then. |
| "waiting until 3:10 PM (this agent sent 20 in an hour)" | One agent can send one person 20 cards an hour. The next ones wait. |
| "waiting" | It is sent as soon as possible. If that takes long, an administrator can look at the channel. |
| "not needed any more" | The approval was settled, a newer message took its place, or the person lost access before it went out. |
| "not sent: …" | The channel refused it, for the reason that follows. |
| "Everyone else after 3:01 PM" | Only the agent's approval team was told so far. The others are told then, unless somebody decides first. |
| "Told in Taskbay only." | Nobody got a message outside Taskbay, for example because nobody has linked an account. |

Messages about older revisions are under **Earlier revisions**. An administrator chooses who hears of an agent's approvals first, and whether they can be decided in a chat, [on the page of the agent](connect-an-agent.md#who-hears-of-its-approvals).

### If you work alone

With real sign-in and only one person, nobody is left to approve. Set `A2A_APPROVAL_SELF_REVIEW=allow` for the web process and the worker, and restart ([Configuration](../reference/configuration.md#authentication-people)). Local mode (`npx agent-taskbay`) already works this way. A decision by someone who had a part in the work is marked in its record. If more people should review, leave the setting alone and [give a second person access](teams-and-grants.md).

### Ask for an approval yourself

A person can record an action that needs sign-off even if the agent did not ask. Open a task and choose **Request approval** under **Approvals**. Fill in what needs approval, context for the reviewer, the message (or the values for the agent's form, if its newest question has one), risk, expiry, and optionally an assignee. You cannot decide your own request, except where people [work alone](#if-you-work-alone), but you can withdraw it. While the agent waits for a decision on a request of its own, yours would be refused, so the card says so instead of offering the button. See [Build an agent for Taskbay](build-an-agent-for-taskbay.md#ask-for-approval) for how agents open them.

## Own a task

Tasks started outside Taskbay and tracked by someone work the same way: **tracking is not claiming**, so a tracked task has no owner until someone claims or is assigned it.

Open a task from **Work** or **Home**. If it waits for something, the top of its page says for what and for whom, with a button that takes you there. The **Ownership** card shows the assignee, the due time (or "overdue"), and an "ESCALATED" tag, with the last few ownership events.

| Action | Who can do it |
| --- | --- |
| **Claim** an unowned task | Any operator or administrator with operate access to the agent |
| **Release** your own task | The owner, or an administrator (the button reads "Take away" for an administrator acting on someone else) |
| **Assign** to a person | The owner, or an administrator, or anyone if the task is unowned. The assignee must be able to operate that agent. |
| **Set due** / **Clear** | Same as assign. A due time must be in the future and within one year. |
| **Add note** | Any operator or administrator with access |

Ownership cannot change once the task is finished. Claiming a task owned by someone else is refused ("This task is already owned by someone else."). Ownership is a console concept: it is not sent to the agent.

Internal notes are visible to your team only, up to 4000 characters each, never sent to the agent, and cannot be edited or removed.

## Escalation

An administrator can set where overdue, unfinished work goes. Open **Administration**, then **Policies**.

1. Choose **Applies to**: "All agents", or one agent. An agent-specific rule overrides "All agents".
2. Choose **Escalate to**: an active operator or administrator.
3. **Save rule**. A rule can be turned off and on later.

How it behaves:

- A worker checks every 15 seconds by default (`A2A_DECISION_SWEEP_MS`, minimum 100).
- When a task has passed its due time and is not finished, the console assigns it to the rule's target, records an "escalated" event, and notifies the target and the previous owner. The "escalated" tag shows on the task and in the inbox.
- Each due time escalates at most once. Setting a new due time re-arms it. The level counts how often it happened.
- If the target cannot operate that agent any more, the original owner keeps the task and the event records no target.
- Without a rule, overdue tasks are only flagged as overdue; nothing moves.
- A task needs a due time to be escalated, whether or not it has an owner.

The embedded worker does these sweeps in the same process as the console. With an external worker they run there ([Running and workers](../operations/running-and-workers.md)).

## When it fails

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| "This conversation is waiting for an approval." | An approval in the conversation is open | Decide or reject it, cancel the task, or start a new conversation |
| "The agent asked for an approval, and Taskbay does not know that it got one." | You had a part in the work, so your message would stand in for the approval | Ask someone else to answer, or propose the reply with **Request approval**. If the request was sent back, submit a revised proposal on the approval's page |
| "The agent's answer to your last message was lost" | The connection broke, so the agent may have asked for an approval | Do what the message says. If Taskbay reads the task again, wait a minute. Otherwise do not count on waiting: start a new conversation, or have someone else write there |
| "Nobody is left who may approve it.", or "… who may answer the agent" | Everyone who may operate the agent had a part in the work | Reject the request or cancel the task, then start a new conversation. Or have an administrator give somebody else access to the agent |
| "Not sent: after this was approved, the agent asked for something else." | A newer request replaced the question that you approved an answer to | Decide the newer request. If it is closed, use **Request approval** for what the agent should be told |
| "Not sent: the agent now asks something else …" | The agent's question is not the one that the text was written for | Read the new question, then answer it in the chat or use **Request approval** for the answer |
| "Not sent: the reviewer changed this text, and since then …" | Before the edited text left, the agent asked for an approval of other work that the reviewer had a part in, or the answer to the reviewer's last message was lost | Have someone else answer the agent, or use **Request approval** for what the agent should be told |
| "Not sent: an approval opened in this conversation first." | Your message was still queued when the approval opened | Decide the approval, then send again if it is still needed |
| "Not sent: Taskbay did not get the agent's answer to your message before this one" | The answer to your previous message was lost while this one waited | As for a lost answer above. Then send it again if it is still needed |
| "Not sent: the sender no longer has access to this agent." | The sender was deactivated or lost their grant before the message left | Restore the access, or have someone else send it |
| "You started this work, so someone else must decide it.", or a similar reason | You had a part in the work | Ask another reviewer, reject it, or see [If you work alone](#if-you-work-alone) |
| "You cannot change this text." | Your text would go to a conversation where other work that you had a part in waits for an approval, or where the answer to your last message was lost | Approve it as it is, reject it, request changes, or have someone else edit it |
| "The agent is waiting for a decision on its own request." | You opened a request on a task whose agent already asked | Decide the agent's request first |
| "The agent's own request was sent back for changes." | A reviewer asked for changes to the agent's request, and it can still be revised | Open that approval and submit a revised proposal |
| "This person had a part in the work, so someone else must review it." | You assigned or delegated to someone who is not allowed to decide | Pick someone else |
| "This request is assigned to someone else." | Assigned to another member | Ask the assignee or an administrator, or have them delegate |
| "A newer revision exists; review it before deciding." | The proposal changed while you looked | Reload and review the new revision |
| "A rationale is required for this decision." | Edit, request changes and delegate need a reason | Fill in the rationale |
| "This request has expired." / status Expired | The deadline passed | Open a new request from the task |
| "Policy does not allow this outcome." | The request's policy omitted that outcome | Choose another outcome; policy is set when the request is opened |
| "An edit can change the values but not the form they answer." | You altered the form definition through the API | Edit values only |
| "The delegate cannot operate this agent." | Chosen reviewer has no operate grant | Grant access or pick someone else |
| Buttons are missing | Your role or grants do not allow it. The server decides; hidden buttons are a convenience | Check [Sign in and roles](sign-in-and-roles.md) |
| "This task is already owned by someone else." | Claim on an owned task | Ask the owner or an administrator to release or assign it |
| "The due time must be in the future and within a year." | Invalid due time | Choose a time within that range |
| Task did not escalate | No enabled rule, no due time, the task is finished, or the sweep worker is not running | Check **Administration → Policies** and the worker |

## Limits

- Approval is a decision on content, not a security boundary around the agent. The console sends exactly what was approved; it cannot stop an agent from doing something else.
- Only a "send message" or "send values for a form" action exists. Agents cannot ask for other kinds of action.
- The allowed outcomes are set per request. The UI always allows all of them; the request API (`POST /api/decisions`) accepts a `policy` object. Whether people may review their own work is one setting for the whole installation.
- An agent that uses one conversation ID for all its work is held everywhere by one open approval.
- Nothing requires an approval by itself: the agent or a person has to ask. An "approval required" policy is tracked in [#16](https://github.com/allsrc/agent-taskbay/issues/16). The agent-side contract for echoing the approved digest is [#17](https://github.com/allsrc/agent-taskbay/issues/17).
- Escalation moves one level to one target. There are no chains, schedules or working hours.
- Ownership and due time are local to the console. The agent's task state is independent.

## Further reading

- [Decision record: decision aggregates](../archive/adr/0015-decision-aggregates.md)

## Related

- [Notifications](notifications.md): how reviewers learn that something needs them.
- [Build an agent for Taskbay](build-an-agent-for-taskbay.md): how agents open approvals.
- [Sign in and roles](sign-in-and-roles.md): roles, teams, grants.
- [Human-in-the-loop concepts](../concepts/human-in-the-loop.md)
- [Use the console](use-the-console.md): the other screens, from chat to settings.
