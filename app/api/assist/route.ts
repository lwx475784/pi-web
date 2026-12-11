import { createAssistRequestHandler } from "@/lib/assist";
import { getModelRuntimeWithExtensions } from "@/lib/model-runtime";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

// Composer assist (ADR 0010): POST { provider, modelId, purpose: "enhance" | "suggest",
// userText?, context? } streams a one-shot completion as SSE. The shared runtime validates
// provider/modelId and resolves credentials; the system prompts live in lib/assist.ts.
const handleAssist = createAssistRequestHandler({ getRuntime: () => getModelRuntimeWithExtensions() });

export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return Response.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(req)) {
    return Response.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  return handleAssist(req);
}

// Explicit cancel: abort the run the live stream is serving, if any.
export async function DELETE(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return Response.json({ error: "Untrusted API request" }, { status: 403 });
  }
  return handleAssist(req);
}