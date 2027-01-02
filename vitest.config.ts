import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const exclude = [...configDefaults.exclude, ".claude/**"];
const databaseTests = "**/*.db.{test,spec}.?(c|m)[jt]s?(x)";

export default defineConfig({
  test: {
    // A test belongs to a group by its file name. Database files run one after another: embedded PGlite is slow to start.
    projects: [
      { extends: true, test: { name: "unit", include: configDefaults.include, exclude: [...exclude, databaseTests] } },
      { extends: true, test: { name: "db", include: [databaseTests], exclude, testTimeout: 30_000, hookTimeout: 30_000, maxWorkers: 1 } },
    ],
  },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
});
