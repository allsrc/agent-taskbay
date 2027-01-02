"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Callout } from "@/components/patterns/data-display";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { ChannelFormProps } from "./forms";

/** Microsoft takes the password login away from this server, and from no other. */
const LOSES_PASSWORDS = "smtp.office365.com";
const text = (value: unknown) => typeof value === "string" ? value : "";

/** One field. `field` gets what ties it to its label and its help. */
function Setting({ id, label, help, field }: { id: string; label: string; help?: string; field(ids: { id: string; "aria-describedby"?: string }): ReactNode }) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {field({ id, ...(help ? { "aria-describedby": `${id}-help` } : {}) })}
      {help && <FieldDescription id={`${id}-help`} className="text-xs">{help}</FieldDescription>}
    </Field>
  );
}

/** The mail server and the sender. The state, the errors and the other actions are on the page around it. */
export function EmailForm({ settings: { config, emailHosts, hasSecret, state }, save, saving }: ChannelFormProps) {
  const stored = { host: text(config.host), port: config.port === 465 ? "465" : "587", user: text(config.user) };
  const [host, setHost] = useState(emailHosts.includes(stored.host) ? stored.host : emailHosts[0] ?? "");
  const [port, setPort] = useState(stored.port);
  const [user, setUser] = useState(stored.user);
  const [password, setPassword] = useState("");
  const [fromName, setFromName] = useState(text(config.fromName) || "Agent Taskbay");
  const [from, setFrom] = useState(text(config.from));
  const [typedDomains, setDomains] = useState(Array.isArray(config.domains) ? config.domains.join(", ") : null);
  /** The domain of the sender, until somebody types another one. */
  const domains = typedDomains ?? (from.includes("@") ? from.slice(from.lastIndexOf("@") + 1).trim().toLowerCase() : "");
  const login = user.trim(), sameServer = host === stored.host && port === stored.port && login === stored.user;
  /** A stored password is never sent to another server, or for another user. */
  const keeps = sameServer && hasSecret && login !== "";

  const submit = () => {
    void save({
      config: { host, port: Number(port), user: login, from: from.trim(), fromName: fromName.trim(), domains: domains.split(/[\s,;]+/).map((domain) => domain.replace(/^@/, "").toLowerCase()).filter(Boolean) },
      ...(login && password ? { secret: { password } } : {}),
      // What was typed stays when nothing was saved. The page says why.
    }).then(() => setPassword(""), () => undefined);
  };

  return (
    <form className="flex flex-col gap-5" onSubmit={(event) => { event.preventDefault(); if (!saving) submit(); }}>
      <div className="grid gap-5 sm:grid-cols-2">
        <Setting id="email-host" label="Mail server" help="The operator names the servers that may be used here, in A2A_CHANNELS."
          field={(ids) => emailHosts.length === 1 ? <Input {...ids} value={host} readOnly className="text-muted-foreground" />
            : <NativeSelect {...ids} required value={host} onChange={(event) => setHost(event.target.value)}>{emailHosts.map((name) => <option key={name}>{name}</option>)}</NativeSelect>} />
        <Setting id="email-port" label="Port" help="Encrypted either way. Most servers use 587."
          field={(ids) => <NativeSelect {...ids} value={port} onChange={(event) => setPort(event.target.value)}><option value="587">587 (STARTTLS)</option><option value="465">465 (TLS)</option></NativeSelect>} />
        <Setting id="email-user" label="User name (optional)" help="Leave it empty if the server knows this installation by its network address."
          field={(ids) => <Input {...ids} value={user} maxLength={320} onChange={(event) => setUser(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />} />
        {login && <Setting id="email-password" label="Password" help={keeps ? "Stored. Leave it empty to keep it." : stored.user && !sameServer ? "Type it again, because the server, the port or the user name changed." : "Stored encrypted, and never shown again."}
          field={(ids) => <Input {...ids} type="password" value={password} required={!keeps} maxLength={1000} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" />} />}
      </div>
      {host === LOSES_PASSWORDS && <Callout tone="warning">Microsoft starts to switch off password login here at the end of January 2027. Use a relay or High Volume Email.</Callout>}
      <div className="grid gap-5 sm:grid-cols-2">
        <Setting id="email-from-name" label="Sender name" field={(ids) => <Input {...ids} value={fromName} required maxLength={100} onChange={(event) => setFromName(event.target.value)} autoComplete="off" />} />
        <Setting id="email-from" label="Sender address" help="Mail that cannot be delivered comes back to it, so somebody should read its mailbox."
          field={(ids) => <Input {...ids} type="email" value={from} required maxLength={320} onChange={(event) => setFrom(event.target.value)} autoComplete="off" placeholder="taskbay@example.com" />} />
      </div>
      <Setting id="email-domains" label="Allowed domains" help="People can link an address in these domains only. Put a comma between several."
        field={(ids) => <Input {...ids} value={domains} required onChange={(event) => setDomains(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="example.com" />} />
      <Button type="submit" disabled={saving} className="self-start">Save and check</Button>
      {state === "on" && <p className="text-sm text-muted-foreground">Next, link your own address in <Link href="/settings" className="text-foreground underline underline-offset-4">Settings</Link> and send yourself a test there. “Accepted by the mail server” is the best that Taskbay can know. Whether a mail arrived, only its reader sees.</p>}
    </form>
  );
}
