"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ChannelFormProps } from "./forms";

/** Where each notification is posted, and the key that signs it. */
export function WebhookForm({ settings: { config, hasSecret, state }, save, saving }: ChannelFormProps) {
  const stored = typeof config.url === "string" ? config.url : "";
  const [url, setUrl] = useState(stored);
  const [key, setKey] = useState("");
  const address = url.trim(), moved = address !== stored;
  const submit = () => { void save({ config: { url: address }, ...(key ? { secret: { key } } : {}) }).then(() => { setUrl(address); setKey(""); }, () => undefined); };
  return (
    <form className="flex flex-col gap-5" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <Field>
        <FieldLabel htmlFor="webhook-url">Address</FieldLabel>
        <Input id="webhook-url" type="url" value={url} required maxLength={2000} onChange={(event) => setUrl(event.target.value)} autoComplete="off" spellCheck={false} placeholder="https://hooks.example.com/taskbay" aria-describedby="webhook-url-help" className="font-mono" />
        <FieldDescription id="webhook-url-help" className="text-xs">Each notification is posted here.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="webhook-key">Key</FieldLabel>
        <Input id="webhook-key" type="password" value={key} required={!hasSecret || moved} minLength={32} maxLength={1000} onChange={(event) => setKey(event.target.value)} autoComplete="new-password" aria-describedby="webhook-key-help" className="font-mono" />
        <FieldDescription id="webhook-key-help" className="text-xs">{!hasSecret ? "At least 32 random characters. Your receiver checks the signature with the same key. It is stored encrypted and never shown again."
          : moved ? "Type it again, because the address changed." : "Stored. Leave it empty to keep it."}</FieldDescription>
      </Field>
      <Button type="submit" disabled={saving} className="self-start">{state === "on" || state === "broken" ? "Save" : "Save and turn on"}</Button>
    </form>
  );
}
