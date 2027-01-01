// Which layer may import which. Spread into eslint.config.mjs after the Next.js configs, which register the
// "import" plugin and its TypeScript resolver. Every file of src belongs to exactly one layer, so options never override each other.
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = import.meta.url;

const CODE = "**/*.{ts,tsx,mts,js,mjs}";
const IMPORT_TYPE = { selector: "TSImportType", message: "Use a top-level `import type`. An inline import() type is invisible to the layer rules." };
const PLAIN_PATH = { selector: "ImportExpression[source.type!='Literal']", message: "Write the path of an import() as a plain string. Any other form is invisible to the layer rules." };
const CLIENT_SERVER = { selector: "Program:has(> ExpressionStatement[directive='use client']) :matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression)[source.value=/(^@.|[.].)server./]",
  message: "A client component never imports src/server, types included. Use src/shared." };
const SERVER_PACKAGES = "^(node:|server-only$|next/(headers|server|cache)$|@mikro-orm/|@a2a-js/|@aws-sdk/|@azure/|@grpc/|undici$|jose$|openid-client$|ipaddr\\.js$)";
const ORM = "^@mikro-orm/";
/** A value that hides per request is how the signed-in person once travelled: code that never named an actor still had one. */
const HIDDEN = { packages: "^(node:)?async_hooks$", message: "Pass the actor as an argument. No value may travel hidden along a request." };
/** Base UI renders `type="button"` unless told otherwise, so a form whose button does not say what it is never submits. */
const FORMS = [
  { selector: "JSXElement[openingElement.name.name='form'] JSXOpeningElement[name.name=/^[Bb]utton$/]:not(:has(> JSXAttribute[name.name='type']))",
    message: "Say what this button does in its form: type=\"submit\" or type=\"button\". Without a type it submits nothing." },
  { selector: "JSXElement[openingElement.name.name='form']:not(:has(JSXAttribute[name.name='type'][value.value='submit'])):not(:has(JSXOpeningElement[name.name='form'] > JSXAttribute[name.name='id']))",
    message: "A form needs a button with type=\"submit\", or an id that a submit button outside it names in `form`." },
  { selector: "JSXOpeningElement[name.name=/^[Bb]utton$/]:has(> JSXAttribute[name.name='form']):not(:has(> JSXAttribute[name.name='type'][value.value='submit']))",
    message: "A button that names a form needs type=\"submit\"." },
];
const PROCESS = { name: "process", message: "Read configuration in runtime or an adapter and pass it in." };
const FETCH = { name: "fetch", message: "Use apiFetch from src/lib/api-fetch.ts, or a helper in src/lib. It reports an ended session and words the errors." };
/** Any package except these. */
const onlyPackages = (...names) => `^(?![./]|@/${names.map((name) => `|${name}$`).join("")})`;

/** `no-restricted-imports` does not look at import(). A selector cannot hold a slash inside a regular expression, so slashes are written as \u002f. */
const lazyPackages = (packages, message) => ({ selector: `ImportExpression[source.value=/${packages.replaceAll("/", "\\u002f")}/]`, message });

/** One layer: its files, the folders of src it may import (everything else in src is refused), and packages and globals it may not. A pure layer never uses `process`. */
const layer = (name, folder, allow, message, { ignores = [], packages, syntax = [], pure = false, globals = pure ? [PROCESS] : [] } = {}) => ({
  name: `taskbay/${name}`, files: folder.map((path) => `src/${path}`), ignores: ["**/*.test.*", ...ignores],
  rules: {
    "import/no-restricted-paths": ["error", { basePath: fileURLToPath(new URL(".", ROOT)), zones: [{ target: "./src", from: "./src", except: allow.map((path) => `./${path}`), message }] }],
    "no-restricted-imports": ["error", { patterns: [{ regex: HIDDEN.packages, message: HIDDEN.message }, ...(packages ? [{ regex: packages, message: `Not in this layer: ${message}` }] : [])] }],
    "no-restricted-syntax": ["error", IMPORT_TYPE, PLAIN_PATH, lazyPackages(HIDDEN.packages, HIDDEN.message), ...(packages ? [lazyPackages(packages, `Not in this layer: ${message}`)] : []), ...syntax],
    "no-restricted-globals": globals.length ? ["error", { checkGlobalObject: true, globals }] : "off",
  },
});

/** Outbound HTTP (safe fetch, URL safety) is the one adapter kind that others build on. */
const BASE = "outbound-http";
const kinds = readdirSync(new URL("./src/server/adapters/", ROOT), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const INWARD = ["server/domain", "server/application", "shared"];
const UI = ["components", "hooks", "lib", "store", "shared"];

const boundaries = [
  layer("shared", [`shared/${CODE}`], ["shared"], "src/shared is pure code for browser and server; it imports only src/shared.", { packages: onlyPackages(), pure: true }),
  layer("domain", [`server/domain/${CODE}`], ["server/domain", "shared"], "Domain code imports only domain code and src/shared.", { packages: onlyPackages(), pure: true }),
  layer("ports", [`server/application/ports/${CODE}`], ["server/domain", "server/application/ports", "shared"],
    "A port is a contract: it imports domain, other ports and src/shared, never a service.", { packages: onlyPackages(), pure: true }),
  layer("application", [`server/application/${CODE}`], INWARD,
    "Application code imports domain, application and src/shared, plus node:crypto and zod. Anything else is an adapter behind a port in application/ports.",
    { ignores: ["src/server/application/ports/**"], packages: onlyPackages("node:crypto", "zod"), pure: true }),
  ...kinds.map((kind) => layer(`adapter-${kind}`, [`server/adapters/${kind}/${CODE}`],
    ["server/domain", "server/application/ports", "shared", `server/adapters/${kind}`, ...(kind === BASE ? [] : [`server/adapters/${BASE}`])],
    "An adapter imports domain, application/ports, src/shared and its own kind. Services, other adapters and the signed-in person are wired in runtime.",
    { packages: kind === "db" ? undefined : ORM })),
  layer("runtime", [`server/runtime/${CODE}`], [...INWARD, "server/adapters", "server/runtime"],
    "Runtime wires services to adapters; it never imports workers, HTTP helpers, routes or browser code."),
  layer("workers", [`server/workers/${CODE}`], [...INWARD, "server/runtime", "server/workers"], "Workers call runtime, never adapters.", { packages: ORM }),
  layer("http", [`server/http/${CODE}`], [...INWARD, "server/runtime", "server/http"], "HTTP helpers use runtime, never adapters.", { packages: ORM }),
  layer("routes", [`app/api/${CODE}`], [...INWARD, "app/api", "server/runtime", "server/http"],
    "A route parses, calls runtime and shapes the response. It never imports adapters, entities or browser code.", { packages: ORM }),
  layer("pages", [`app/${CODE}`], ["app", ...UI, "styles", "server/runtime"], "Pages import UI, src/shared and, in server components only, runtime.",
    { ignores: ["src/app/api/**"], packages: ORM, syntax: [CLIENT_SERVER, ...FORMS], globals: [FETCH] }),
  layer("ui", [`components/${CODE}`, `hooks/${CODE}`, `store/${CODE}`], UI, "Browser code never imports src/server. Shared types and pure helpers live in src/shared.", { packages: SERVER_PACKAGES, syntax: FORMS, globals: [FETCH] }),
  layer("lib", [`lib/${CODE}`], ["lib", "shared"], "src/lib holds browser helpers; it imports src/lib and src/shared.", { packages: SERVER_PACKAGES }),
  layer("entry", ["*.ts"], ["server/runtime", "server/workers"], "Process entry points start runtime and workers.", { ignores: ["src/instrumentation-client.ts"] }),
  layer("browser-entry", ["instrumentation-client.ts"], ["lib"], "It runs in the browser before the console and only connects src/lib to Next.js.", { packages: SERVER_PACKAGES }),
];

export default boundaries;
