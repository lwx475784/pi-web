import { existsSync } from "node:fs";
import { NextResponse } from "next/server";
import { getGlobalSettingsPath, readGlobalSettings, updateGlobalSettings } from "@/lib/global-settings-file";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// Settings › General's switches for composer assist (ADR 0010): Input
// Prediction's master switch and whether Prompt Enhancement carries a bounded
// conversation context. pi-web's own keys, kept under the `composerAssist`
// object of the global settings.json, written under the lock pi's
// SettingsManager takes. Both features default off, so an absent key reads
// as off and choosing off removes it, as a queue-mode save removes pi's
// default value. The client hooks read these keys via this route before each
// request starts; nothing pushes to running sessions, because no session's
// agent consumes these keys.

type ComposerAssistKey = "inputPrediction" | "enhanceIncludeContext";
type ComposerAssistSettings = Record<ComposerAssistKey, boolean>;
const KEYS: readonly ComposerAssistKey[] = ["inputPrediction", "enhanceIncludeContext"];

const OBJECT_KEY = "composerAssist";

function isSettingsObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function composerAssistOf(settings: Record<string, unknown>): ComposerAssistSettings {
  const stored = isSettingsObject(settings[OBJECT_KEY]) ? settings[OBJECT_KEY] : {};
  return {
    inputPrediction: stored.inputPrediction === true,
    enhanceIncludeContext: stored.enhanceIncludeContext === true,
  };
}

async function readComposerAssist(): Promise<ComposerAssistSettings> {
  return readGlobalSettings(getGlobalSettingsPath(), composerAssistOf);
}

function errorResponse(error: unknown) {
  return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
}

export async function GET() {
  try {
    return NextResponse.json(await readComposerAssist());
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const update: Partial<ComposerAssistSettings> = {};
  for (const key of KEYS) {
    const value = (body as Record<string, unknown> | null)?.[key];
    if (value === undefined) continue;
    if (typeof value !== "boolean") {
      return NextResponse.json({ error: `${key} must be a boolean` }, { status: 400 });
    }
    update[key] = value;
  }
  if (Object.keys(update).length === 0) {
    return NextResponse.json({ error: "Nothing to change: give inputPrediction or enhanceIncludeContext" }, { status: 400 });
  }
  try {
    // Both features are off by default: with nothing on, no file appears.
    if (Object.values(update).includes(true) || existsSync(getGlobalSettingsPath())) {
      await updateGlobalSettings(getGlobalSettingsPath(), (settings) => {
        const composerAssist = settings[OBJECT_KEY];
        // A `composerAssist` that is not an object is refused rather than replaced (as `codemode`'s is).
        if (composerAssist !== undefined && !isSettingsObject(composerAssist)) {
          throw new Error(`Invalid settings.json: ${OBJECT_KEY} must be an object`);
        }
        const stored = composerAssist ?? {};
        for (const key of KEYS) {
          const value = update[key];
          if (value === true) stored[key] = true;
          else if (value === false) delete stored[key];
        }
        if (Object.keys(stored).length === 0) delete settings[OBJECT_KEY];
        else settings[OBJECT_KEY] = stored;
      });
    }
    return NextResponse.json(await readComposerAssist());
  } catch (error) {
    return errorResponse(error);
  }
}