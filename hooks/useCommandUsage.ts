import { useEffect, useState } from "react";
import type { CommandUsage } from "@/lib/command-usage-types";

// The Usage Ledger (ADR 0011) for the settings panels: skills, prompt
// templates and extensions each order their rows by how often the commands
// are used. Freshness is deliberately loose — the ledger changes at most a
// few times a minute — so one fetch is cached process-wide for TTL_MS and
// every consumer shares it. A failed or missing fetch leaves the panels on
// their existing order.

const TTL_MS = 60_000;

let cache: { at: number; usage: CommandUsage } | null = null;
let inFlight: Promise<CommandUsage> | null = null;

const EMPTY: CommandUsage = { commands: {} };

async function fetchUsage(): Promise<CommandUsage> {
  const res = await fetch("/api/command-usage");
  if (!res.ok) throw new Error(`command-usage fetch failed: ${res.status}`);
  const data = (await res.json()) as Partial<CommandUsage>;
  if (!data || typeof data !== "object" || !data.commands || typeof data.commands !== "object") {
    throw new Error("command-usage response is not a ledger");
  }
  return data as CommandUsage;
}

/** The ledger, shared across every mounted panel; null until the first load lands. */
export function useCommandUsage(): CommandUsage | null {
  const [usage, setUsage] = useState<CommandUsage | null>(cache?.usage ?? null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        if (cache && Date.now() - cache.at < TTL_MS) {
          if (!cancelled) setUsage(cache.usage);
          return;
        }
        inFlight = inFlight ?? fetchUsage().finally(() => {
          inFlight = null;
        });
        const next = await inFlight;
        cache = { at: Date.now(), usage: next };
        if (!cancelled) setUsage(next);
      } catch {
        if (!cancelled) setUsage(cache?.usage ?? EMPTY);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  return usage;
}

/** The count for one ledger key; unknown keys read as 0. */
export function usageCount(usage: CommandUsage | null, key: string): number {
  return usage?.commands[key]?.count ?? 0;
}

/** Test seam: forget the process-wide cache. */
export function resetCommandUsageClientCache(): void {
  cache = null;
}