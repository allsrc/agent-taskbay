"use client";

import type { ReactNode } from "react";
import { ContentViewer } from "@/components/content-viewer";
import { PartRenderer } from "@/components/PartRenderer";
import { APPROVAL_REQUEST_MEDIA_TYPE } from "@/lib/chat-activity";
import { A2UI_MEDIA_TYPES, isA2uiPart } from "@/shared/a2ui";
import type { NormalizedPart } from "@/shared/parts";
import { FORM_LIMITS, STRUCTURED_FORM_MEDIA_TYPE, parseFormDefinition, type FormDefinition } from "@/shared/structured-form";
import type { ThreadMessage } from "@/shared/task-types";

type Value = string | number | boolean;
type Values = Record<string, Value | Value[]>;
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isPlain = (value: unknown): value is Value => ["string", "number", "boolean"].includes(typeof value);
const inWords = (value: Value) => (typeof value === "boolean" ? (value ? "Yes" : "No") : String(value));
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

/** An object of plain values or lists of them, such as the answer to a form. Anything deeper keeps the full JSON view. */
function flatValues(value: unknown): Values | undefined {
  if (!isObject(value)) return undefined;
  const entries = Object.values(value);
  return entries.length > 0 && entries.length <= FORM_LIMITS.fields && entries.every((item) => isPlain(item) || (Array.isArray(item) && item.every(isPlain))) ? value as Values : undefined;
}

/** The form that a person's message answers: the last one the agent sent before it, else the form a new task starts with. Undefined when the values do not fit it. */
export function answeredForm(messages: readonly ThreadMessage[], index: number, startForm?: FormDefinition): FormDefinition | undefined {
  const asked = messages.slice(0, index).reverse().filter((message) => message.role === "agent").flatMap((message) => message.parts)
    .find((part) => part.mediaType === STRUCTURED_FORM_MEDIA_TYPE);
  const form = asked ? parseFormDefinition(asked.value) : startForm;
  const values = messages[index]?.parts.map((part) => (part.kind === "data" ? flatValues(part.value) : undefined)).find(Boolean);
  return form && values && Object.keys(values).every((key) => form.fields.some((field) => field.key === key)) ? form : undefined;
}

function ValueList({ values, form }: { values: Values; form?: FormDefinition }) {
  // The form's order, because stored JSON does not keep one.
  const keys = form ? form.fields.map((field) => field.key).filter((key) => Object.hasOwn(values, key)) : Object.keys(values);
  return (
    <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
      {keys.map((key) => {
        const field = form?.fields.find((candidate) => candidate.key === key);
        const value = values[key];
        const label = field?.type === "enum" ? field.options.find((option) => option.value === value)?.label : undefined;
        return (
          <div key={key} className="contents">
            <dt className="text-muted-foreground">{field?.label ?? key}</dt>
            <dd className="font-medium break-words whitespace-pre-wrap">{label ?? (Array.isArray(value) ? value.map(inWords).join(", ") : inWords(value))}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/** What an agent asks for with a structured part, or null when Taskbay does not know the kind. */
function askedInWords(part: NormalizedPart): ReactNode {
  if (part.mediaType === APPROVAL_REQUEST_MEDIA_TYPE) {
    // The decision itself is made on the approval card under the task.
    const { title, risk } = isObject(part.value) ? part.value : {};
    return (
      <p data-testid="approval-request-part">
        Asked for approval: <span className="font-medium">{text(title) ?? "an action"}</span>
        {text(risk) && <span className="text-muted-foreground"> · {text(risk)} risk</span>}
      </p>
    );
  }
  if (part.mediaType === STRUCTURED_FORM_MEDIA_TYPE) {
    const form = parseFormDefinition(part.value);
    return form && (
      <>
        <p>Asked to fill in: <span className="font-medium">{form.title}</span></p>
        <p className="text-muted-foreground text-xs">{form.fields.map((field) => field.label).join(", ")}</p>
      </>
    );
  }
  return isA2uiPart(part) ? <p>Sent controls to use in the conversation.</p> : null;
}

/** What a person answered with a structured part, or null when it is not a plain answer. */
function answeredInWords(part: NormalizedPart, form?: FormDefinition): ReactNode {
  if (A2UI_MEDIA_TYPES.includes(part.mediaType)) {
    const action = isObject(part.value) && isObject(part.value.action) ? part.value.action : undefined;
    if (!text(action?.name)) return null;
    const context = flatValues(action?.context);
    return (
      <>
        <p>Used the agent&apos;s controls: <span className="font-medium">{text(action?.name)}</span></p>
        {context && <ValueList values={context} />}
      </>
    );
  }
  const values = flatValues(part.value);
  return values ? <><p>{form ? <>Filled in: <span className="font-medium">{form.title}</span></> : "Sent these values:"}</p><ValueList values={values} form={form} /></> : null;
}

/**
 * One part of a message, the same on every screen: text through the shared content viewer, requests and answers in words with the
 * exact payload one click away, and everything else through the full part renderer.
 */
export function BubblePart({ part, onUser = false, form }: {
  part: NormalizedPart;
  /** The message came from a person. */
  onUser?: boolean;
  /** The form the message answers (see `answeredForm`), for the names of its fields. */
  form?: FormDefinition;
}) {
  if (part.kind === "text" && typeof part.value === "string") {
    return <ContentViewer text={part.value} mediaType={part.mediaType} align={onUser ? "end" : "start"} infer={!onUser} />;
  }
  if (part.kind === "data") {
    const words = onUser ? answeredInWords(part, form) : askedInWords(part);
    if (words) {
      return (
        <div className="w-full text-sm" data-testid="part-in-words">
          {words}
          <details className="mt-1.5">
            <summary className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 w-fit cursor-pointer rounded text-xs outline-none focus-visible:ring-3">
              Show the {onUser ? "answer" : "request"} as sent
            </summary>
            <div className="mt-2"><PartRenderer part={part} /></div>
          </details>
        </div>
      );
    }
  } else if (onUser) {
    const name = part.filename ?? (part.kind === "url" ? String(part.value) : "file");
    return (
      <div className="border-border bg-background rounded-lg border px-2 py-1.5 font-mono text-[11.5px] font-medium break-words">
        {part.kind === "url" ? "URL" : "FILE"} · {name}
      </div>
    );
  }
  return <div className="w-full"><PartRenderer part={part} /></div>;
}
