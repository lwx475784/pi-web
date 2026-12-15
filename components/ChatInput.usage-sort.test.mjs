import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const {
  buildSlashCommandLayout,
  filterSlashCommands,
  slashCommandUsageKey,
  compareByUsageThenName,
} = await jiti.import("../lib/composer-slash-commands.ts");
const { sortByCommandUsage } = await jiti.import("../lib/command-usage-types.ts");

const t = (key) => key;
const names = (commands) => commands.map((command) => command.name);

const usage = {
  commands: {
    "skill:frequent": { count: 9, source: "skill" },
    "skill:rare": { count: 1, source: "skill" },
    "daily-brief": { count: 4, source: "prompt" },
    "weekly-brief": { count: 0.5, source: "prompt" }, // malformed: not a positive int? still counted
  },
};

test("the ledger key is the command's own name; built-ins have none", () => {
  assert.equal(slashCommandUsageKey({ name: "skill:x", source: "skill" }), "skill:x");
  assert.equal(slashCommandUsageKey({ name: "daily-brief", source: "prompt" }), "daily-brief");
  assert.equal(slashCommandUsageKey({ name: "compact", description: "x", source: "builtin" }), "");
});

test("frequency orders a group; the name breaks ties; unseen commands sink", () => {
  const commands = [
    { name: "skill:rare", description: "Rare", source: "skill" },
    { name: "skill:frequent", description: "Frequent", source: "skill" },
    { name: "skill:never-used-b", description: "Never", source: "skill" },
    { name: "skill:never-used-a", description: "Never", source: "skill" },
  ];
  const ordered = [...commands].sort((a, b) => compareByUsageThenName(a, b, usage));
  assert.deepEqual(names(ordered), [
    "skill:frequent",
    "skill:rare",
    "skill:never-used-a",
    "skill:never-used-b",
  ]);
});

test("the layout sorts within each source group and keeps the group order", () => {
  const commands = [
    { name: "skill:rare", description: "Rare", source: "skill" },
    { name: "compact", description: "Compact", source: "builtin" },
    { name: "weekly-brief", description: "Weekly", source: "prompt" },
    { name: "daily-brief", description: "Daily", source: "prompt" },
    { name: "skill:frequent", description: "Frequent", source: "skill" },
  ];
  const layout = buildSlashCommandLayout(commands, {}, "", usage);
  assert.deepEqual(layout.groups.map((group) => group.source), ["builtin", "prompt", "skill"]);
  assert.deepEqual(names(layout.groups.find((g) => g.source === "prompt").items.map((i) => i.command)), [
    "daily-brief",
    "weekly-brief",
  ]);
  assert.deepEqual(names(layout.groups.find((g) => g.source === "skill").items.map((i) => i.command)), [
    "skill:frequent",
    "skill:rare",
  ]);
  // Selection indices follow the rendered order.
  assert.deepEqual(
    layout.groups.flatMap((group) => group.items.map((item) => item.index)),
    [0, 1, 2, 3, 4],
  );
});

test("a searched palette keeps match ranking first, frequency within a rank", () => {
  const commands = [
    { name: "skill:review-old", description: "Review", source: "skill" },
    { name: "skill:review", description: "Review", source: "skill" },
    { name: "skill:review-new", description: "Review a PR", source: "skill" },
  ];
  const ledger = {
    commands: {
      "skill:review-new": { count: 50 },
      "skill:review": { count: 2 },
      "skill:review-old": { count: 1 },
    },
  };
  const matches = filterSlashCommands(commands, "review", t, ledger);
  // The exact match (rank 0) stays ahead; among the prefix matches (rank 1)
  // frequency decides.
  assert.deepEqual(names(matches), ["skill:review", "skill:review-new", "skill:review-old"]);
});

test("search falls back to the old order when there is no ledger", () => {
  const commands = [
    { name: "skill:zeta", description: "Z", source: "skill" },
    { name: "skill:alpha", description: "A", source: "skill" },
  ];
  assert.deepEqual(names(filterSlashCommands(commands, "", t)), ["skill:alpha", "skill:zeta"]);
  const layout = buildSlashCommandLayout(commands, {});
  assert.deepEqual(names(layout.commands), ["skill:alpha", "skill:zeta"]);
});

test("sortByCommandUsage orders settings rows and keeps the tie order", () => {
  const rows = [{ name: "b" }, { name: "a" }, { name: "c" }];
  const ledger = { commands: { a: { count: 2 }, c: { count: 7 } } };
  assert.deepEqual(
    sortByCommandUsage(rows, ledger, (row) => row.name).map((row) => row.name),
    ["c", "a", "b"],
  );
  // A null ledger leaves the list untouched.
  assert.deepEqual(sortByCommandUsage(rows, null, (row) => row.name).map((row) => row.name), ["b", "a", "c"]);
});