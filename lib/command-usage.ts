import { readFileSync, statSync } from "fs";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { join } from "path";

// The Usage Ledger (docs/adr/0011): a pi plugin (~/.pi/agent/extensions/
// command-usage-ledger.ts) is the single writer of command-usage.json in the
// agent directory; Pi Web only reads it to rank slash commands. The file
// changes at most a few times a minute, so reads are cached by mtime with a
// TTL floor: real-time freshness is not a requirement (the user's words).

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

const EMPTY: CommandUsage = { commands: {} };
const CACHE_TTL_MS = 30_000;

let cache: { mtimeMs: number; readAt: number; usage: CommandUsage } | null = null;

function ledgerPath(): string {
  return join(getAgentDir(), "command-usage.json");
}

/** The ledger as of now, at most one disk read per CACHE_TTL_MS while the file is unchanged. */
export function readCommandUsage(): CommandUsage {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(ledgerPath()).mtimeMs;
  } catch {
    return EMPTY; // No ledger yet: every command reads as zero.
  }
  const now = Date.now();
  if (cache && cache.mtimeMs === mtimeMs && now - cache.readAt < CACHE_TTL_MS) return cache.usage;
  let usage: CommandUsage = EMPTY;
  try {
    const parsed = JSON.parse(readFileSync(ledgerPath(), "utf8")) as Partial<CommandUsage>;
    if (parsed && parsed.commands && typeof parsed.commands === "object") {
      const commands: Record<string, CommandUsageEntry> = {};
      for (const [key, entry] of Object.entries(parsed.commands)) {
        if (entry && typeof entry === "object" && typeof entry.count === "number" && entry.count > 0) {
          commands[key] = {
            count: entry.count,
            ...(typeof entry.lastUsed === "string" ? { lastUsed: entry.lastUsed } : {}),
            ...(typeof entry.source === "string" ? { source: entry.source } : {}),
            ...(typeof entry.path === "string" ? { path: entry.path } : {}),
          };
        }
      }
      usage = { commands };
    }
  } catch {
    usage = EMPTY; // A half-written or broken ledger reads as empty, never throws.
  }
  cache = { mtimeMs, readAt: now, usage };
  return usage;
}

/** The count for one ledger key; unknown and malformed keys read as 0. */
export function commandUsageCount(usage: CommandUsage, key: string): number {
  return usage.commands[key]?.count ?? 0;
}

/**
 * Order a settings list by the Usage Ledger: most used first, ties broken by
 * `compareTies` (the list's existing order, so never-seen rows keep it). The
 * settings panels for skills, prompt templates and extensions all sort this
 * way (ADR 0011); the slash palette has its own copy in
 * composer-slash-commands.ts because it also ranks by match quality.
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

/** Test seam: drop the mtime cache so the next read goes to disk again. */
export function resetCommandUsageCache(): void {
  cache = null;
}