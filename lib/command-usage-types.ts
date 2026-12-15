// The Usage Ledger (使用台账, docs/adr/0011) as its consumers see it: the
// shape of command-usage.json and the ordering the settings panels apply.
// Browser-safe — no Node built-ins — because the settings components import
// it directly; the server-side reader is lib/command-usage.ts, which imports
// these types from here (the prompts-limits.ts split, for the same reason).

export type CommandUsageEntry = {
  count: number;
  lastUsed?: string;
  source?: string;
  path?: string;
};

export type CommandUsage = {
  /** Ledger key → entry. Keys: `skill:<name>`, a template's name, an extension command's name. */
  commands: Record<string, CommandUsageEntry>;
};

/**
 * Order a settings list by the Usage Ledger: most used first, ties broken by
 * `compareTies` (the list's existing order, so never-seen rows keep it). The
 * settings panels for skills, prompt templates and extensions all sort this
 * way; the slash palette has its own copy in composer-slash-commands.ts
 * because it also ranks by match quality.
 */
export function sortByCommandUsage<T>(
  items: T[],
  usage: CommandUsage | null | undefined,
  keyOf: (item: T) => string,
  compareTies: (a: T, b: T) => number = () => 0,
): T[] {
  const countOf = (item: T) => (usage ? usage.commands[keyOf(item)]?.count ?? 0 : 0);
  return [...items].sort((a, b) => {
    const countA = countOf(a);
    const countB = countOf(b);
    if (countA !== countB) return countB - countA;
    return compareTies(a, b);
  });
}