import { NextResponse } from "next/server";
import { readCommandUsage } from "@/lib/command-usage";

export const dynamic = "force-dynamic";

// GET /api/command-usage — the Usage Ledger (docs/adr/0011) as the settings
// panels and the slash palette read it. The plugin owns the file; this route
// only serves it, with the module's mtime+TTL cache in front.
export async function GET() {
  try {
    return NextResponse.json(readCommandUsage());
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}