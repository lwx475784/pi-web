import { NextResponse } from "next/server";
import {
  createPromptTemplate,
  deletePromptTemplate,
  listPromptTemplates,
  savePromptTemplate,
} from "@/lib/prompts-service";

export const dynamic = "force-dynamic";

interface Refusal {
  status: number;
  error: string;
  code?: string;
}

function refusal({ status, error, code }: Refusal) {
  return NextResponse.json(code ? { error, code } : { error }, { status });
}

function saved(result: { ok: true; template?: unknown } | (Refusal & { ok: false })) {
  if (!result.ok) return refusal(result);
  return NextResponse.json({ template: result.template });
}

// GET /api/prompts — the global prompt templates pi loads as /commands, newest first.
export async function GET() {
  try {
    return NextResponse.json({ templates: await listPromptTemplates() });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// POST /api/prompts — create a template. Body: { name, description?, argumentHint?, content }.
export async function POST(req: Request) {
  try {
    return saved(await createPromptTemplate((await req.json()) as never));
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// PUT /api/prompts — save a template's fields, renaming it when newName differs.
// Body: { name, newName?, description?, argumentHint?, content, baseMtimeMs }.
// A file changed on disk since baseMtimeMs answers 409 code "stale".
export async function PUT(req: Request) {
  try {
    return saved(await savePromptTemplate((await req.json()) as never));
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

// DELETE /api/prompts — remove a template file. Body: { name, baseMtimeMs }.
export async function DELETE(req: Request) {
  try {
    const result = await deletePromptTemplate((await req.json()) as never);
    if (!result.ok) return refusal(result);
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}