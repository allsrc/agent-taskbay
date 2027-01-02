# Connect email

> Who this is for: an operator and an administrator who want Taskbay to tell people by email that something needs them. At the end the mail server is connected, and you have sent a test to yourself.

A mail says what there is to do, which agent asks, how risky it is and when it expires, and links to the page in Taskbay. People decide there, after signing in. A mail never holds the title, the text or the action of a request, no link in it decides anything, and nobody reads replies.

Taskbay hands each mail to a mail server that you name, over SMTP. **"Accepted by the mail server" is the best that it can know.** A mail that is returned later goes to the mailbox of the sender, and Taskbay does not read it.

This was tested with a mail server inside the test suite. Nobody has tried it with Microsoft 365, Google Workspace or another provider yet.

## Before you start

- Access to the environment of the web process and of every worker.
- An administrator of Taskbay, and a real sign-in ([Sign in and roles](sign-in-and-roles.md)).
- A mail server that takes mail from your network over TLS, at port 587 or 465. Only the worker connects to it, so the worker needs the way out.
- A sender address such as `taskbay@example.com`, in a domain whose SPF record names that server and for which it signs with DKIM. Otherwise many mailboxes sort the mails out as spam. Somebody should read the mailbox of this address, because mail that cannot be delivered comes back to it.

## 1. Allow the mail server

Name it in [`A2A_CHANNELS`](../reference/configuration.md#notifications), the same for the web process and every worker, and restart them. Nobody can use another server from the browser.

```bash
A2A_CHANNELS=email:smtp.example.com
```

To offer a choice of servers, repeat it: `email:smtp.example.com,email:smtp.example.net`.

If your own certificate authority signed the certificate of the server, start the worker with Node's `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`. There is no switch that skips the check. `NODE_TLS_REJECT_UNAUTHORIZED=0` changes nothing here.

## 2. Enter the settings

Open **Admin**, then **Channels**, then **Email**.

| Field | What to enter |
| --- | --- |
| Mail server | One that the operator allowed |
| Port | 587, which starts TLS after the connection, or 465, which begins with it. Both are encrypted. A server without TLS is refused |
| User name, password | A login that only Taskbay uses. Leave the user name empty if the server knows your network address. The password is stored encrypted and never shown again. After a change of the server, the port or the user name you have to type it again |
| Sender name, sender address | What people see as the sender |
| Allowed domains | People can link an address in these domains only. `example.com` does not include `mail.example.com` |

Choose **Save and check**. Taskbay connects, checks the certificate and logs in. It sends nothing, so the check cannot tell whether the server accepts your sender.

## 3. Send yourself a test

Link your own address under **Settings**: Taskbay sends a code there, and you type it in. Then choose **Send me a test**. Everybody else links their own address the same way. Taskbay sends nothing to an address before its owner typed the code, apart from that code.

## Settings for some providers

What the providers write about their limits and prices changes. Follow the links before you decide.

### Microsoft 365

**Do not start with `smtp.office365.com` and a password.** Microsoft [switches this login off by default](https://techcommunity.microsoft.com/blog/exchange/exchange-online-smtp-auth-basic-authentication-deprecation-timeline/4489835) from the end of January 2027, and Taskbay cannot use the login that replaces it. The SMTP relay of Microsoft 365 itself listens at port 25 only, which Taskbay does not use. Use a relay of your own, or High Volume Email if all your people are in the same tenant:

- [High Volume Email](https://learn.microsoft.com/en-us/exchange/mail-flow-best-practices/high-volume-mails-m365): server `smtp.hve.mx.microsoft`, port 587, with the address and the password of a High Volume Email account.
- It needs an Azure billing policy, and it takes a password only where no security default or policy blocks that.
- It sends to people of your tenant only, and it cannot receive. Mail that cannot be delivered does not come back to it.

### Google Workspace

| Way | Server | Login | Set up |
| --- | --- | --- | --- |
| [SMTP relay](https://knowledge.workspace.google.com/admin/gmail/advanced/route-outgoing-smtp-relay-messages-through-google) | `smtp-relay.gmail.com`, port 587 | None | In the Admin console, allow only addresses in your domains, only the network address of the worker, and require TLS. A change can take 24 hours |
| [App password](https://support.google.com/accounts/answer/185833) | `smtp.gmail.com`, port 587 or 465 | The account and an app password | The account needs 2-Step Verification. In a work account the option may be missing all the same; then use the SMTP relay. A new account password ends the app password. 2,000 mails a day |

### Any other relay

1. Ask for the name of the server, its port, and a login that only Taskbay uses.
2. Check that SPF names the relay, that the relay signs with DKIM for the domain of the sender, and that the domain has a DMARC record.
3. Turn click tracking off. It rewrites the links in the mails.

## What people get

- One mail holds up to 20 notices, each with its own link.
- Taskbay sends at most 25 mails a minute.
- An agent whose name looks like a link, such as `shop.example.com`, is called "an agent" in a mail, because mail programs would make a link of it. In the name of a person the dot stands in brackets then, as in `dana[.]lee`.
- The name of an agent is cut after 60 characters.
- If the connection breaks while the mail is handed over, or before the server has answered, nobody knows whether the server took it. Taskbay then sends its notices once more, and some people may get them twice. The second mail has the same message ID as long as it holds the same notices. If another one was added meanwhile, it is a new mail.

## When it fails

The page of the channel says what is wrong, and the worker checks again by itself. Its log has the error number of the mail server, never its text, because that often holds the address:

```text
[agent-taskbay] the mail server did not take a call: EENVELOPE RCPT TO 550 5.1.1
```

| What you read | Cause | What to do |
| --- | --- | --- |
| The mail server no longer accepts the login. | The password is wrong or has expired, or the server offers no password login | Enter the login again. At Microsoft 365, see [above](#microsoft-365) |
| The mail server offers no secure connection, or its certificate cannot be trusted. | The port and the kind of TLS do not fit, the certificate is for another name, or your own authority signed it | Try the other port. Allow the server under the name in its certificate. Set `NODE_EXTRA_CA_CERTS` |
| The mail server takes no mail from this sender. | The login may not send as this address, the server wants a login or takes no password any more, or it does not know or blocks your network address. At Exchange also after too many errors, or when the mailbox of the sender is full. At Amazon SES the sender is not verified, or in the sandbox the person who gets the mail | Look up the number in the log. Taskbay tries again after an hour. **Check now** tries sooner |
| The mail server cannot be reached. / does not answer. | A firewall, a wrong port, or the server is down or asks to try again | Connect to it from the host of the worker: `openssl s_client -starttls smtp -connect smtp.example.com:587` |
| The mail server refused this address. | The mailbox does not exist | The person checks the address, or chooses **Send me a test**, under **Settings**. Until then they get no mail |
| The mail server refused this message. | A rule of the server, such as a spam filter. If it refuses every message, it means the sender or your network, in words that Taskbay does not know: the channel then stays on, and Taskbay does not send these mails again | Look up the number in the log, and allow the sender there |
| Addresses must end in … | The address is not in an allowed domain | Use another one, or add the domain |
| Messages wait, and the channel is on | The server said that there were too many mails. Taskbay waits a minute, ten minutes, or an hour when a daily limit is reached | Nothing. If it happens often, ask for a higher limit |
| The mail was accepted and did not arrive | It was returned, or sorted out as spam | Look into the mailbox of the sender, and into the spam folder |

## Limits

- No login with OAuth, and none without TLS.
- Addresses with letters outside ASCII, before or after the `@`, are refused. Upper and lower case make no difference.
- Mails are in English.
- Returned mails and replies are not read.

## Related

- [Notifications](notifications.md)
- [Configuration reference](../reference/configuration.md#notifications)
- [Running and workers](../operations/running-and-workers.md)
