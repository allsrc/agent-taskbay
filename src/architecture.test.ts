import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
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

/** The wrong imports that `eslint-suppressions.json` stands for. That file holds only a count per file, so without this list one of
 * them could be swapped for another. The list only gets shorter; the last slice of stage 1 deletes it together with the file. */
const SUPPRESSED: Record<string, string[]> = {
  "src/app/api/admin/security/route.ts": ["auth/config", "auth/principal-context", "db/entities", "db/grant-repository", "db/identity-repository", "db/orm", "db/people-repository"].map((name) => `@/server/adapters/${name}`),
  "src/app/api/agents/[agentId]/ag-ui/route.ts": ["@/server/adapters/agui/run-input", "@/server/adapters/agui/translator"],
  "src/app/api/agents/preview/route.ts": ["@/server/adapters/a2a/gateway"],
  "src/app/api/auth/callback/route.ts": ["auth/config", "auth/oidc", "db/identity-repository", "db/orm"].map((name) => `@/server/adapters/${name}`),
  "src/app/api/auth/login/route.ts": ["auth/config", "auth/oidc", "db/identity-repository", "db/orm"].map((name) => `@/server/adapters/${name}`),
  "src/app/api/auth/logout/route.ts": ["auth/oidc", "auth/principal-context", "db/identity-repository", "db/orm"].map((name) => `@/server/adapters/${name}`),
  "src/app/api/auth/session/route.ts": ["@/server/adapters/auth/config", "@/server/adapters/auth/principal-context"],
  "src/app/api/tasks/events/route.ts": ["@/server/adapters/live/freshness-stream"],
  "src/app/identity-boundary.tsx": ["@/server/adapters/auth/config"],
  "src/server/adapters/db/agent-registry.ts": ["../../application/services/access-policy", "../../application/services/agent-catalog", "../../application/services/authorization"],
  "src/server/adapters/db/security-repository.ts": ["../../application/services/access-policy", "../auth/principal-context"],
};

describe("architecture", () => {
  const eslint = new ESLint({ cwd: ROOT });

  it.each([
    ["src/server/domain/probe.ts", 'import type { A } from "@/server/application/ports/identity"; export type B = A;'],
    ["src/server/application/services/probe.ts", 'export const a = () => import("../../adapters/db/orm");'],
    ["src/server/adapters/a2a/probe.ts", 'export { withJobEntityManager } from "../db/orm";'],
    ["src/app/api/probe/route.ts", 'export { TeamEntity } from "@/server/adapters/db/entities";'],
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
    ["an inline import type", "src/server/runtime/probe.ts", 'export type A = import("./audit").AuditPage;', "no-restricted-syntax"],
  ])("refuses %s", async (_name, filePath, code, rule) => {
    const [result] = await eslint.lintText(code, { filePath });
    expect(result.messages.map((message) => message.ruleId)).toContain(rule);
  }, 60_000);

  it("suppresses only the wrong imports that are listed", async () => {
    const suppressed = Object.keys(JSON.parse(readFileSync(join(ROOT, "eslint-suppressions.json"), "utf8"))).filter((file) => files.includes(file));
    const results = suppressed.length ? await eslint.lintFiles(suppressed) : []; // The ESLint class does not read the suppressions file.
    const unlisted = results.flatMap(({ filePath, messages }) => {
      const file = relative(ROOT, filePath).replaceAll("\\", "/");
      return messages.filter(({ severity }) => severity === 2).filter(({ message }) => !SUPPRESSED[file]?.some((name) => message.startsWith(`Unexpected path "${name}" `)))
        .map(({ message }) => `${file}: ${message}`);
    });
    expect(unlisted).toEqual([]);
  }, 60_000);

  it("puts every source file in a layer", async () => {
    const configs = await Promise.all(files.map(async (file) => [file, await eslint.calculateConfigForFile(join(ROOT, file))] as const));
    expect(configs.filter(([, config]) => !config?.rules?.["import/no-restricted-paths"]).map(([file]) => file)).toEqual([]);
  }, 60_000);

  it("has one group of modules that import each other at run time, and no new one", () => {
    // Stage 1 slice S1a takes this one apart; the list is then empty and stays empty.
    expect(cycles()).toEqual([["agent-approvals", "commands", "decisions", "task-persistence"].map((name) => `src/server/runtime/${name}.ts`)]);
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
