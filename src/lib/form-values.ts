import type { FormField } from "@/shared/structured-form";

type Value = string | number | boolean;

/** One value of a form in words: the name of a chosen option, Yes or No, else the value itself. */
export function valueInWords(value: Value | Value[], field?: FormField): string {
  if (Array.isArray(value)) return value.map((item) => valueInWords(item, field)).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return (field?.type === "enum" && field.options.find((option) => option.value === value)?.label) || String(value);
}
