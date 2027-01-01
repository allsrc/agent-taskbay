"use client";

import type { ReactNode } from "react";
import { ReadingOrder, type NamedText } from "@/components/approvals/reading-order";
import { FormFields } from "@/components/chat/structured-form";
import { Textarea } from "@/components/ui/textarea";
import { valueInWords } from "@/lib/form-values";
import { parseFormDefinition, validateForm, type FormValues } from "@/shared/structured-form";
import type { DecisionRequestView, ProposedAction } from "@/shared/decision-types";

/**
 * One renderer per typed action kind. A new kind adds an entry here (view and editor) and a server variant;
 * the review page itself never inspects action content.
 */
interface ActionRenderer<K extends ProposedAction["kind"] = ProposedAction["kind"]> {
  label: string;
  view(action: Extract<ProposedAction, { kind: K }>): ReactNode;
  /** Editor for an edit-before-approve; returns the replacement action. */
  editor(props: { action: Extract<ProposedAction, { kind: K }>; onChange: (action: Extract<ProposedAction, { kind: K }>) => void; disabled?: boolean; id: string }): ReactNode;
  isValid(action: Extract<ProposedAction, { kind: K }>): boolean;
  /** What `view` shows, as plain text. */
  texts(action: Extract<ProposedAction, { kind: K }>): NamedText[];
}

const dataText = ({ data }: Extract<ProposedAction, { kind: "send_message" }>) => (data && Object.keys(data).length > 0 ? JSON.stringify(data, null, 2) : undefined);
const sendMessage: ActionRenderer<"send_message"> = {
  label: "Reply to the agent",
  view: (action) => (
    <>
      <p className="whitespace-pre-wrap break-words text-[14px]" data-testid="proposed-text">{action.text}</p>
      {dataText(action) && <pre className="bg-secondary mt-2 max-h-48 overflow-auto rounded-md p-2 font-mono text-[11px]">{dataText(action)}</pre>}
    </>
  ),
  texts: (action) => [["Reply", action.text], ["Data", dataText(action) ?? ""]],
  editor: ({ action, onChange, disabled, id }) => (
    <Textarea id={id} aria-label="Edited reply" value={action.text} disabled={disabled} rows={5}
      onChange={(event) => onChange({ ...action, text: event.target.value })} />
  ),
  isValid: (action) => action.text.trim().length > 0 && action.text.length <= 20_000,
};
/** Each field of the form with its value in words. A field left empty is listed too: the reviewer approves that it stays empty. */
function formRows({ form: raw, values }: Extract<ProposedAction, { kind: "send_data" }>): Array<[key: string, label: string, value: string]> {
  const form = parseFormDefinition(raw);
  return (form?.fields.map((field) => field.key) ?? Object.keys(values)).map((key) => {
    const value = values[key], field = form?.fields.find((candidate) => candidate.key === key);
    return [key, field?.label ?? key, value === undefined || value === "" ? "—" : valueInWords(value, field)];
  });
}
/** Structured reply (ADR 0015 addendum): the pinned form gives each value its label; only the values are editable. */
const sendData: ActionRenderer<"send_data"> = {
  label: "Filled-in form for the agent",
  view: (action) => {
    const form = parseFormDefinition(action.form);
    return (
      <div data-testid="proposed-data">
        {form && <p className="mb-1.5 text-[13px] font-medium">{form.title}</p>}
        <dl className="grid grid-cols-[minmax(0,40%)_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
          {formRows(action).map(([key, label, value]) => (
            <div key={key} className="contents"><dt className="text-muted-foreground">{label}</dt>
              <dd className="break-words">{value}</dd></div>
          ))}
        </dl>
      </div>
    );
  },
  texts: (action) => [["Form", [parseFormDefinition(action.form)?.title ?? "", ...formRows(action).map(([, label, value]) => `${label}: ${value}`)].join("\n").trim()]],
  editor: ({ action, onChange, disabled, id }) => {
    const form = parseFormDefinition(action.form);
    if (!form) return <p role="alert" className="text-destructive text-sm">This form cannot be edited.</p>;
    const values: FormValues = action.values;
    const errors = validateForm(form, values).errors;
    return (
      <div id={id} role="group" aria-label="Edited values" className="flex flex-col gap-3">
        <FormFields form={form} values={values} errors={errors} disabled={disabled}
          onChange={(key, value) => { const next = { ...action.values } as Record<string, string | number | boolean>; if (value === undefined || value === "") delete next[key]; else next[key] = value; onChange({ ...action, values: next }); }} />
      </div>
    );
  },
  isValid: (action) => { const form = parseFormDefinition(action.form); return !!form && Object.keys(validateForm(form, action.values).errors).length === 0; },
};
const RENDERERS: { [K in ProposedAction["kind"]]: ActionRenderer<K> } = { send_message: sendMessage, send_data: sendData };

// The registry is indexed by a discriminant, so TypeScript cannot correlate the entry with the action; one cast contains that.
const rendererFor = (action: ProposedAction) => RENDERERS[action.kind] as ActionRenderer;

export const actionLabel = (action: ProposedAction) => rendererFor(action).label;
export const isActionValid = (action: ProposedAction) => rendererFor(action).isValid(action);
export function ProposedActionView({ action }: { action: ProposedAction }) { return <>{rendererFor(action).view(action)}</>; }
export const actionTexts = (action: ProposedAction) => rendererFor(action).texts(action);
/** Belongs under the exact action wherever somebody decides on it. The title and the summary are read together with it, so a character in one can mislead about all. */
export function ActionInOrder({ action, request: { title, summary }, className }: { action: ProposedAction; request: Pick<DecisionRequestView, "title" | "summary">; className?: string }) {
  return <ReadingOrder className={className} texts={[["Title", title], ["Summary", summary], ...actionTexts(action)]} />;
}
export function ProposedActionEditor(props: { action: ProposedAction; onChange: (action: ProposedAction) => void; disabled?: boolean; id: string }) {
  return <>{rendererFor(props.action).editor(props)}</>;
}
