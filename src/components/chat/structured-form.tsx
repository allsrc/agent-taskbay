"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { TheirText } from "@/components/patterns/their-text";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { initialValues, validateForm, type FormDefinition, type FormErrors, type FormField, type FormSubmission, type FormValues } from "@/shared/structured-form";

/**
 * Renders an agent-supplied form from the allowlisted field kinds only. Every string is rendered as text; the
 * submission is the validated values object, sent back as an ordinary application/json data part.
 */
export function StructuredForm({ form, disabled, onSubmit }: { form: FormDefinition; disabled?: boolean; onSubmit: (submission: FormSubmission) => void | Promise<void> }) {
  const [values, setValues] = useState<FormValues>(() => initialValues(form));
  const [errors, setErrors] = useState<FormErrors>({});

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const result = validateForm(form, values);
    setErrors(result.errors);
    if (Object.keys(result.errors).length === 0) void onSubmit(result.submission);
  }

  return (
    <form onSubmit={submit} noValidate aria-label={form.title} className="flex w-full min-w-[260px] flex-col gap-3" data-testid="structured-form">
      <div>
        <TheirText className="text-[14px] font-medium">{form.title}</TheirText>
        {form.description && <TheirText className="text-muted-foreground mt-0.5 text-xs">{form.description}</TheirText>}
      </div>
      <FormFields form={form} values={values} errors={errors} disabled={disabled} onChange={(key, value) => setValues((current) => ({ ...current, [key]: value }))} />
      <div><Button type="submit" variant="default" size="sm" disabled={disabled}><bdi>{form.submitLabel}</bdi></Button></div>
    </form>
  );
}

/** The controlled field list shared by the chat form and the approval editor. Strings render as text only. */
export function FormFields({ form, values, errors, disabled, onChange }: {
  form: FormDefinition; values: FormValues; errors: FormErrors; disabled?: boolean; onChange: (key: string, value: FormValues[string]) => void;
}) {
  const base = useId();
  return (
    <>
      {form.fields.map((field) => {
        const id = `${base}-${field.key}`;
        const error = errors[field.key];
        return (
          <div key={field.key} className="flex flex-col gap-1">
            {field.type === "boolean" ? (
              <label htmlFor={id} className="own-box flex items-center gap-2 text-sm">
                <input id={id} type="checkbox" className="size-4 accent-brand" checked={values[field.key] === true} disabled={disabled}
                  onChange={(event) => onChange(field.key, event.target.checked)} />
                <bdi className="min-w-0">{field.label}</bdi>
              </label>
            ) : (
              <label htmlFor={id} className="own-box text-sm font-medium"><bdi>{field.label}</bdi>{field.required && <span aria-hidden className="text-brand-text"> *</span>}</label>
            )}
            {field.type !== "boolean" && <FieldInput id={id} field={field} value={values[field.key]} disabled={disabled} invalid={!!error} onChange={(value) => onChange(field.key, value)} />}
            {field.description && <TheirText id={`${id}-hint`} className="text-muted-foreground text-xs">{field.description}</TheirText>}
            {error && <p id={`${id}-error`} role="alert" className="text-danger text-xs">{error}</p>}
          </div>
        );
      })}
    </>
  );
}

function FieldInput({ id, field, value, disabled, invalid, onChange }: {
  id: string; field: Exclude<FormField, { type: "boolean" }>; value: FormValues[string]; disabled?: boolean; invalid: boolean; onChange: (value: FormValues[string]) => void;
}) {
  const aria = { "aria-invalid": invalid || undefined, "aria-describedby": invalid ? `${id}-error` : field.description ? `${id}-hint` : undefined, "aria-required": field.required || undefined };
  switch (field.type) {
    case "string":
      return field.multiline
        ? <Textarea id={id} dir="auto" rows={4} value={String(value ?? "")} disabled={disabled} maxLength={field.maxLength} onChange={(event) => onChange(event.target.value)} {...aria} />
        : <Input id={id} dir="auto" value={String(value ?? "")} disabled={disabled} maxLength={field.maxLength} onChange={(event) => onChange(event.target.value)} {...aria} />;
    case "number":
    case "integer":
      return <Input id={id} type="number" inputMode={field.type === "integer" ? "numeric" : "decimal"} step={field.type === "integer" ? 1 : "any"} min={field.minimum} max={field.maximum}
        value={value === undefined ? "" : String(value)} disabled={disabled} onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))} {...aria} />;
    case "enum":
      return (
        <NativeSelect id={id} value={String(value ?? "")} disabled={disabled} onChange={(event) => onChange(event.target.value || undefined)} {...aria}>
          <option value="">Select…</option>
          {field.options.map((option) => <option key={option.value} dir="auto" value={option.value}>{option.label}</option>)}
        </NativeSelect>
      );
  }
}
