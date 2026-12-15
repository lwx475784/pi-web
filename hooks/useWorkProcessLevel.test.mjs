import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, Script } from "node:vm";
import ts from "typescript";

// The hook and the store it is built on (useStoredChoice.ts), compiled to run
// in a sandbox whose other imports are React and the level module.
const compile = (file) => new Script(`(function (exports, require) {\n${ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText}\n})`);
const script = compile("./useWorkProcessLevel.ts");
const storeScript = compile("./useStoredChoice.ts");
const levelScript = compile("../lib/work-process-level.ts");
const KEY = "pi-work-process-level";

// A fresh module per fixture: the store caches the choice at module level.
function fixture({ initial = {}, server = false } = {}) {
  const stored = new Map(Object.entries(initial));
  let unsubscribe = null;
  const react = {
    useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot) {
      if (server) return getServerSnapshot();
      unsubscribe ??= subscribe(() => {});
      return getSnapshot();
    },
  };
  const context = createContext({
    ...(!server && {
      window: {
        localStorage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
        addEventListener() {},
        removeEventListener() {},
      },
    }),
  });
  const require = (id) => {
    if (id === "react") return react;
    if (id === "./useStoredChoice") return run(storeScript);
    if (id === "@/lib/work-process-level") return run(levelScript);
    throw new Error(`Unexpected import ${id}`);
  };
  const run = (moduleScript) => {
    const moduleExports = {};
    moduleScript.runInContext(context)(moduleExports, require);
    return moduleExports;
  };
  return { ...run(script), stored };
}

test("without a choice on this browser the work process level is Standard", () => {
  assert.equal(fixture().useWorkProcessLevel(), "standard");
  assert.equal(fixture({ initial: { [KEY]: "bogus" } }).useWorkProcessLevel(), "standard");
  assert.equal(fixture({ server: true, initial: { [KEY]: "detailed" } }).useWorkProcessLevel(), "standard");
});

test("a level chosen in Settings applies and is stored on this browser", () => {
  const page = fixture();
  page.setWorkProcessLevel("simple");
  assert.equal(page.stored.get(KEY), "simple");
  assert.equal(page.useWorkProcessLevel(), "simple");

  assert.equal(fixture({ initial: { [KEY]: "detailed" } }).useWorkProcessLevel(), "detailed");
});
