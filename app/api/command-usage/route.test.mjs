import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(), "pi-web-command-usage-route-"));
const agentDir = join(root, "agent");
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
await mkdir(agentDir, { recursive: true });

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { GET } = await jiti.import("./route.ts");
const { resetCommandUsageCache } = await jiti.import("../../../../lib/command-usage.ts");

const ledgerPath = join(agentDir, "command-usage.json");

after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  return rm(root, { recursive: true, force: true });
});

test("GET serves the ledger as written by the plugin", async () => {
  await writeFile(ledgerPath, JSON.stringify({
    version: 1,
    updatedAt: "2026-12-15T00:00:00.000Z",
    commands: {
      "skill:agent-reach": { count: 30, lastUsed: "2026-12-15T00:00:00.000Z", source: "skill" },
      "daily-brief": { count: 4, source: "prompt" },
    },
    backfill: { "/some/session.jsonl": 123 },
    backfilled: true,
  }));
  resetCommandUsageCache();
  const response = await GET();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.commands, {
    "skill:agent-reach": { count: 30, lastUsed: "2026-12-15T00:00:00.000Z", source: "skill" },
    "daily-brief": { count: 4, source: "prompt" },
  });
});

test("GET answers an empty ledger before the plugin has ever run", async () => {
  await rm(ledgerPath, { force: true });
  resetCommandUsageCache();
  const response = await GET();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { commands: {} });
});