import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(), "pi-web-command-usage-"));
const agentDir = join(root, "agent");
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
await mkdir(agentDir, { recursive: true });

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { readCommandUsage, commandUsageCount, resetCommandUsageCache } =
  await jiti.import("./command-usage.ts");
const { sortByCommandUsage } = await jiti.import("./command-usage-types.ts");

const ledgerPath = join(agentDir, "command-usage.json");

after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  return rm(root, { recursive: true, force: true });
});

test("a missing ledger reads as empty, never throws", () => {
  resetCommandUsageCache();
  const usage = readCommandUsage();
  assert.deepEqual(usage, { commands: {} });
  assert.equal(commandUsageCount(usage, "skill:x"), 0);
});

test("a ledger yields its counts; malformed entries are dropped", async () => {
  await writeFile(ledgerPath, JSON.stringify({
    version: 1,
    commands: {
      "skill:good": { count: 3, lastUsed: "2026-12-15T00:00:00.000Z", source: "skill" },
      "skill:zero": { count: 0 },
      "skill:negative": { count: -2 },
      "skill:bad": { count: "three" },
      "template:good": { count: 1 },
    },
  }));
  resetCommandUsageCache();
  const usage = readCommandUsage();
  assert.equal(commandUsageCount(usage, "skill:good"), 3);
  assert.equal(commandUsageCount(usage, "template:good"), 1);
  assert.equal(commandUsageCount(usage, "skill:zero"), 0);
  assert.equal(commandUsageCount(usage, "skill:negative"), 0);
  assert.equal(commandUsageCount(usage, "skill:bad"), 0);
  assert.equal(commandUsageCount(usage, "skill:unknown"), 0);
});

test("a half-written ledger reads as empty instead of throwing", async () => {
  await writeFile(ledgerPath, "{ not json");
  resetCommandUsageCache();
  assert.deepEqual(readCommandUsage(), { commands: {} });
});

test("the mtime cache serves repeats and picks up a changed file", async () => {
  const { utimesSync } = await import("node:fs");
  // One fixed stamp: computing it per call would drift by the milliseconds
  // between the calls and defeat the point.
  const past = new Date(Date.now() - 10_000);
  await writeFile(ledgerPath, JSON.stringify({ version: 1, commands: { "skill:a": { count: 1 } } }));
  utimesSync(ledgerPath, past, past);
  resetCommandUsageCache();
  assert.equal(commandUsageCount(readCommandUsage(), "skill:a"), 1);
  // Same mtime and inside the TTL: the cached copy answers even if the file
  // changed under it (freshness is deliberately loose).
  await writeFile(ledgerPath, JSON.stringify({ version: 1, commands: { "skill:a": { count: 99 } } }));
  utimesSync(ledgerPath, past, past);
  assert.equal(commandUsageCount(readCommandUsage(), "skill:a"), 1);
  // A new mtime busts the cache.
  const future = new Date(Date.now() + 5000);
  utimesSync(ledgerPath, future, future);
  assert.equal(commandUsageCount(readCommandUsage(), "skill:a"), 99);
});

test("sortByCommandUsage orders by count with a stable tie order", () => {
  const rows = [
    { name: "never" },
    { name: "most" },
    { name: "some" },
  ];
  const usage = { commands: { most: { count: 5 }, some: { count: 2 } } };
  assert.deepEqual(
    sortByCommandUsage(rows, usage, (row) => row.name).map((row) => row.name),
    ["most", "some", "never"],
  );
  // Ties keep the input order (the comparator returns 0).
  const tied = [{ name: "z" }, { name: "a" }];
  assert.deepEqual(
    sortByCommandUsage(tied, usage, (row) => row.name).map((row) => row.name),
    ["z", "a"],
  );
});