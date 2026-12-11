import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-composer-assist-route-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, PUT } = await jiti.import("./route.ts");

const settingsPath = path.join(agentDir, "settings.json");

function put(body, headers = { host: "localhost", "Content-Type": "application/json" }) {
  return PUT(new Request("http://localhost/api/composer-assist", {
    method: "PUT",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

const DEFAULTS = { inputPrediction: false, enhanceIncludeContext: false };

async function storedSettings() {
  return JSON.parse(await readFile(settingsPath, "utf8"));
}

test("both switches default off, with no settings file on a fresh install", async () => {
  await rm(settingsPath, { force: true });
  assert.deepEqual(await (await GET()).json(), DEFAULTS);
  // Both default off: switching one off changes nothing, and no file appears.
  assert.deepEqual(await (await put({ inputPrediction: false })).json(), DEFAULTS);
  await assert.rejects(readFile(settingsPath, "utf8"), { code: "ENOENT" });
});

test("saves each switch under the global composerAssist object, keeping other keys", async () => {
  await writeFile(settingsPath, JSON.stringify({ defaultModel: "m" }));
  const saved = await put({ inputPrediction: true });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { ...DEFAULTS, inputPrediction: true });
  assert.deepEqual(await storedSettings(), { defaultModel: "m", composerAssist: { inputPrediction: true } });

  // One key per choice: the other stays as it was.
  assert.deepEqual(await (await put({ enhanceIncludeContext: true })).json(), { inputPrediction: true, enhanceIncludeContext: true });
  assert.deepEqual(await storedSettings(), {
    defaultModel: "m",
    composerAssist: { inputPrediction: true, enhanceIncludeContext: true },
  });
  assert.deepEqual(await (await GET()).json(), { inputPrediction: true, enhanceIncludeContext: true });

  // Off is the default: the key goes, and the object with it once nothing is left.
  assert.deepEqual(await (await put({ inputPrediction: false })).json(), { ...DEFAULTS, enhanceIncludeContext: true });
  assert.deepEqual(await storedSettings(), { defaultModel: "m", composerAssist: { enhanceIncludeContext: true } });
  assert.deepEqual(await (await put({ enhanceIncludeContext: false })).json(), DEFAULTS);
  assert.deepEqual(await storedSettings(), { defaultModel: "m" });
});

test("reads a malformed or partial composerAssist as off, and refuses a non-object one on save", async () => {
  await writeFile(settingsPath, JSON.stringify({ composerAssist: "yes" }));
  assert.deepEqual(await (await GET()).json(), DEFAULTS);
  assert.equal((await put({ inputPrediction: true })).status, 500);
  assert.deepEqual(await storedSettings(), { composerAssist: "yes" });

  await writeFile(settingsPath, JSON.stringify({ composerAssist: { inputPrediction: true } }));
  assert.deepEqual(await (await GET()).json(), { inputPrediction: true, enhanceIncludeContext: false });
  assert.deepEqual(await (await put({ enhanceIncludeContext: true })).json(), { inputPrediction: true, enhanceIncludeContext: true });
  assert.deepEqual(await storedSettings(), { composerAssist: { inputPrediction: true, enhanceIncludeContext: true } });
});

test("refuses a non-boolean value, an empty choice, a foreign origin and a non-JSON body", async () => {
  await writeFile(settingsPath, JSON.stringify({ defaultModel: "m" }));
  assert.equal((await put({ inputPrediction: "yes" })).status, 400);
  assert.equal((await put({ inputPrediction: true, enhanceIncludeContext: 1 })).status, 400);
  assert.equal((await put({})).status, 400);
  assert.equal((await put("{")).status, 400);
  assert.equal((await put({ inputPrediction: true }, { host: "localhost", "Content-Type": "text/plain" })).status, 415);
  assert.equal((await put({ inputPrediction: true }, { host: "localhost", origin: "https://evil.example", "Content-Type": "application/json" })).status, 403);
  assert.deepEqual(await storedSettings(), { defaultModel: "m" });
});