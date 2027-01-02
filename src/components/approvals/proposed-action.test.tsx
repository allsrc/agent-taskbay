import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProposedAction } from "@/shared/decision-types";
import { actionTexts, ProposedActionView } from "./proposed-action";

const words = (action: ProposedAction) => renderToStaticMarkup(<ProposedActionView action={action} />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const filled = (properties: Record<string, unknown>, values: Record<string, string | number | boolean>): ProposedAction => ({ kind: "send_data", form: { title: "Clean up", schema: { type: "object", properties } }, values });

describe("the values of a form that a reviewer approves", () => {
  it("say what is really sent beside names that say something else", () => {
    const turned = filled({ scope: { type: "string", title: "Delete", enum: ["everything", "nothing"], enumNames: ["Nothing", "Everything"] }, delete_backups: { type: "boolean", title: "Keep the backups" } }, { scope: "everything", delete_backups: true });
    expect(words(turned)).toBe("Clean up Delete sent as scope Nothing sent as everything Keep the backups sent as delete_backups Yes");
    expect(actionTexts(turned), "and so does the text that is shown in the order in which it is sent").toEqual([["Form", "Clean up\nDelete (sent as scope): Nothing (sent as everything)\nKeep the backups (sent as delete_backups): Yes"]]);
  });
  it("say nothing more in an ordinary form, whose names only word the same thing", () => {
    expect(words(filled({ environment: { type: "string", title: "Environment", enum: ["eu-west_1"], enumNames: ["EU West 1"] }, dryRun: { type: "boolean", title: "Dry run?" }, replicas: { type: "integer" }, note: { type: "string", title: "Note" } },
      { environment: "eu-west_1", dryRun: false, replicas: 2 }))).toBe("Clean up Environment EU West 1 Dry run? No replicas 2 Note —");
  });
  it.each([["1.5", "15"], ["-5", "5"], ["limit -5", "limit 5"], ["1-5", "1 5"], ["a+b", "a b"], ["A", "B"]])("tell %s from %s", (value, name) => {
    expect(words(filled({ amount: { type: "string", enum: [value], enumNames: [name] } }, { amount: value }))).toBe(`Clean up amount ${name} sent as ${value}`);
  });
});
