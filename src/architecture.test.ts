import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ESLint } from "eslint";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const list = (folder: string, pattern: RegExp) => readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
  .map((file) => `${folder}/${file.replaceAll("\\", "/")}`).filter((file) => pattern.test(file) && !/\.test\./.test(file));
const files = list("src", /\.tsx?$/);

/** What a file loads at run time: every import and export with a value, and `import()`. Type-only imports do not count. */
function runtimeImports(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(join(ROOT, file), "utf8"), ts.ScriptTarget.Latest);
  const found: string[] = [];
  const add = (node: ts.Node | undefined) => { if (node && ts.isStringLiteralLike(node)) found.push(node.text); };
  const onlyTypes = (elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) => elements.length > 0 && elements.every((element) => element.isTypeOnly);
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (!clause?.isTypeOnly && !(clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) && onlyTypes(clause.namedBindings.elements))) add(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly && !(node.exportClause && ts.isNamedExports(node.exportClause) && onlyTypes(node.exportClause.elements))) add(node.moduleSpecifier);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Groups of modules that import each other at run time, each sorted by name. */
function cycles(): string[][] {
  const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, baseUrl: ROOT, paths: { "@/*": ["./src/*"] } };
  const known = new Set(files);
  const edges = new Map(files.map((file) => [file, runtimeImports(file).flatMap((name) => {
    const found = ts.resolveModuleName(name, join(ROOT, file), options, ts.sys).resolvedModule?.resolvedFileName.replaceAll("\\", "/");
    const local = found?.slice(found.indexOf("/src/") + 1);
    return local && known.has(local) ? [local] : [];
  })]));
  const reach = (start: string) => {
    const seen = new Set<string>(); const queue = [...edges.get(start)!];
    for (let next; (next = queue.pop()) !== undefined;) if (!seen.has(next)) { seen.add(next); queue.push(...edges.get(next)!); }
    return seen;
  };
  const reachable = new Map(files.map((file) => [file, reach(file)]));
  const groups = files.filter((file) => reachable.get(file)!.has(file)).map((file) => files.filter((other) => reachable.get(file)!.has(other) && reachable.get(other)!.has(file)).sort().join(" "));
  return [...new Set(groups)].map((group) => group.split(" "));
}

/** The only files that may make an actor or add a person on their own. Tests and `scripts/verify-*` may too. A new entry is a new way to act. */
const MAKERS: Array<[what: string, names: string[], files: string[]]> = [
  ["acts as Taskbay itself", ["systemActor", "SystemActor"], [
    "scripts/load-events.ts", "scripts/manage-credentials.ts", "scripts/provision-identity.ts",
    "src/server/adapters/db/identity-repository.ts", "src/server/adapters/db/push-repository.ts",
    "src/server/application/services/agent-registry.ts", "src/server/application/services/decisions.ts",
    "src/server/application/services/dispatch-command.ts", "src/server/application/services/task-workflow.ts",
    "src/server/runtime/channels/wiring.ts", "src/server/runtime/commands.ts", "src/server/runtime/decisions.ts", "src/server/runtime/notification-delivery.ts",
    "src/server/runtime/projection-rebuild.ts", "src/server/runtime/push.ts", "src/server/runtime/reconciliation.ts",
    "src/server/runtime/subscriptions.ts", "src/server/runtime/task-persistence.ts"]],
  ["acts as a person", ["personActor", "PersonActor"], ["src/server/http/authenticated-route.ts", "src/server/runtime/access.ts", "src/server/runtime/channels/ports.ts", "src/server/runtime/sign-in.ts"]],
  ["adds a person without an administrator", ["provisionIdentity"], ["src/server/runtime/identity.ts"]],
];

/** Whether code takes one of these names from another module as a value. A type does not count. */
function takes(names: readonly string[], code: string, file = "probe.ts"): boolean {
  const visit = (node: ts.Node): boolean => {
    if (ts.isImportClause(node) && node.isTypeOnly || ts.isExportDeclaration(node) && node.isTypeOnly) return false;
    if ((ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) && !node.isTypeOnly && names.includes((node.propertyName ?? node.name).text)) return true;
    // From `import * as module` or `await import()`.
    if (ts.isPropertyAccessExpression(node) && names.includes(node.name.text)) return true;
    if (ts.isBindingElement(node) && names.includes((node.propertyName ?? node.name).getText(source))) return true;
    return ts.forEachChild(node, visit) ?? false;
  };
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest);
  return visit(source);
}

describe("architecture", () => {
  const eslint = new ESLint({ cwd: ROOT });

  it.each([
    ["src/server/domain/probe.ts", 'import type { A } from "@/server/application/ports/identity"; export type B = A;'],
    ["src/server/application/services/probe.ts", 'export const a = () => import("../../adapters/db/orm");'],
    ["src/server/adapters/a2a/probe.ts", 'export { withJobEntityManager } from "../db/orm";'],
    ["src/app/api/probe/route.ts", 'export { TeamEntity } from "@/server/adapters/db/entities";'],
    ["src/app/probe/page.tsx", 'import { TeamEntity } from "@/server/adapters/db/entities"; export default TeamEntity;'],
    ["src/app/layout.tsx", 'export { loadAuthConfig } from "@/server/adapters/auth/config";'],
    ["src/lib/probe.ts", 'export const a = () => import("@/server/runtime/identity");'],
    ["src/components/probe.tsx", 'export { resolvePrincipal } from "@/server/runtime/identity";'],
  ])("refuses a wrong import in %s", async (filePath, code) => {
    const [result] = await eslint.lintText(code, { filePath });
    expect(result.messages.map((message) => message.ruleId)).toContain("import/no-restricted-paths");
  }, 60_000);

  it.each([
    ["a package in domain code", "src/server/domain/probe.ts", 'export { z } from "zod";', "no-restricted-imports"],
    ["a package loaded later in domain code", "src/server/domain/probe.ts", 'export const a = () => import("zod");', "no-restricted-syntax"],
    ["the ORM loaded later in a route", "src/app/api/probe/route.ts", 'export const a = () => import("@mikro-orm/core");', "no-restricted-syntax"],
    ["a computed import path", "src/server/domain/probe.ts", "export const a = () => import(`../adapters/db/orm`);", "no-restricted-syntax"],
    ["the environment in a service", "src/server/application/services/probe.ts", "export const a = process.env.A;", "no-restricted-globals"],
    ["the environment by name", "src/server/domain/probe.ts", 'export const a = process["env"].A;', "no-restricted-globals"],
    ["the environment taken apart", "src/server/application/ports/probe.ts", "export const { env } = process;", "no-restricted-globals"],
    ["the environment of the global object", "src/shared/probe.ts", "export const a = globalThis.process.env.A;", "no-restricted-globals"],
    ["a server import in a client page", "src/app/probe/page.tsx", '"use client"; import { a } from "@/server/runtime/identity"; export default a;', "no-restricted-syntax"],
    ["a server export in a client page", "src/app/probe/page.tsx", '"use client"; export { resolvePrincipal } from "@/server/runtime/identity";', "no-restricted-syntax"],
    ["a server module loaded later in a client page", "src/app/probe/page.tsx", '"use client"; export const a = () => import("@/server/runtime/identity");', "no-restricted-syntax"],
    ["a hidden value along a request in runtime", "src/server/runtime/probe.ts", 'export { AsyncLocalStorage } from "node:async_hooks";', "no-restricted-imports"],
    ["the same in an adapter, without the prefix", "src/server/adapters/db/probe.ts", 'export { AsyncLocalStorage } from "async_hooks";', "no-restricted-imports"],
    ["the same loaded later in a route", "src/app/api/probe/route.ts", 'export const a = () => import("node:async_hooks");', "no-restricted-syntax"],
    ["a fetch of its own in a page", "src/app/probe/page.tsx", 'export const a = () => fetch("/api/agents");', "no-restricted-globals"],
    ["a fetch of its own in a component", "src/components/probe.tsx", 'export const a = () => window.fetch("/api/agents");', "no-restricted-globals"],
    ["an inline import type", "src/server/runtime/probe.ts", 'export type A = import("./audit").AuditPage;', "no-restricted-syntax"],
  ])("refuses %s", async (_name, filePath, code, rule) => {
    const [result] = await eslint.lintText(code, { filePath });
    expect(result.messages.map((message) => message.ruleId)).toContain(rule);
  }, 60_000);

  it.each([
    ["its button has no type", '<form onSubmit={save}><Button>Save</Button></form>', 2],
    ["one of its buttons has no type", '<form onSubmit={save}><div><button>More</button></div><Button type="submit">Save</Button></form>', 1],
    ["no button submits it", '<form onSubmit={save}><Button type="button">Save</Button></form>', 1],
    ["the button outside it has no type", '<><form id="note" onSubmit={save}><input /></form><Button form="note">Save</Button></>', 1],
    ["every button says what it does", '<form onSubmit={save}><Button type="button">More</Button><Button type="submit">Save</Button></form>', 0],
    ["a button outside submits it", '<><form id="note" onSubmit={save}><input /></form><Button type="submit" form="note">Save</Button><Button>Close</Button></>', 0],
  ])("checks a form: %s", async (_case, jsx, problems) => {
    const code = `export function Probe({ save, Button }: { save: () => void; Button: "button" }) { return ${jsx}; }`;
    for (const filePath of ["src/components/probe.tsx", "src/app/probe/page.tsx"]) {
      const [result] = await eslint.lintText(code, { filePath });
      expect(result.messages.map((message) => message.ruleId), filePath).toEqual(Array.from({ length: problems }, () => "no-restricted-syntax"));
    }
  }, 60_000);

  it("keeps no list of exceptions", () => {
    expect(existsSync(join(ROOT, "eslint-suppressions.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.lint).toBe("eslint");
  });

  it.each(MAKERS)("only the listed code %s", (_what, names, expected) => {
    const scripts = list("scripts", /\.(ts|mjs)$/).filter((file) => !file.startsWith("scripts/verify-"));
    expect([...scripts, ...files].filter((file) => takes(names, readFileSync(join(ROOT, file), "utf8"), file)).sort()).toEqual([...expected].sort());
  });
  it("lets only the channels turn a link into the person behind it", () => {
    const folder = "src/server/runtime/channels/";
    const users = files.filter((file) => takes(["channelPorts", "channelUnitOfWork", "channelWiring"], readFileSync(join(ROOT, file), "utf8"), file));
    expect(users).toContain(`${folder}wiring.ts`);
    expect(users.filter((file) => !file.startsWith(folder))).toEqual([]);
  });
  it.each([
    [true, 'import { systemActor } from "./actor";'], [true, 'import { type Actor, systemActor as me } from "./actor";'], [true, 'export { systemActor } from "./actor";'],
    [true, 'import * as actors from "./actor"; actors.systemActor("push");'], [true, 'const { systemActor } = await import("./actor");'],
    [false, 'import type { systemActor } from "./actor";'], [false, 'import { type systemActor } from "./actor";'], [false, "// systemActor"],
  ])("finds a taken name (%s): %s", (found, code) => { expect(takes(["systemActor"], code)).toBe(found); });

  it("puts every source file in a layer", async () => {
    const configs = await Promise.all(files.map(async (file) => [file, await eslint.calculateConfigForFile(join(ROOT, file))] as const));
    expect(configs.filter(([, config]) => !config?.rules?.["import/no-restricted-paths"]).map(([file]) => file)).toEqual([]);
  }, 60_000);

  it("has no modules that import each other at run time", () => {
    expect(cycles()).toEqual([]);
  }, 60_000);

  it("points every relative import in scripts at a file that exists", () => {
    // The plain scripts are not type-checked, so a moved file would only fail when the script runs.
    const missing = list("scripts", /\.(mjs|ts)$/).flatMap((file) => runtimeImports(file).filter((name) => name.startsWith(".")).filter((name) => {
      const target = resolve(dirname(join(ROOT, file)), name);
      return !["", ".ts", ".tsx", ".mjs", "/index.ts"].some((extension) => /\.\w+$/.test(target + extension) && existsSync(target + extension));
    }).map((name) => `${file}: ${name}`));
    expect(missing).toEqual([]);
  });
});
