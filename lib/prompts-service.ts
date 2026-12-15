import { existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from "fs";
import { join, sep } from "path";
import { DefaultResourceLoader, getAgentDir } from "@earendil-works/pi-coding-agent";

export const PROMPT_NAME_MAX_LENGTH = 64;
export const PROMPT_CONTENT_MAX_LENGTH = 60_000;
export const PROMPT_DESCRIPTION_MAX_LENGTH = 200;
export const PROMPT_ARGUMENT_HINT_MAX_LENGTH = 60;

/** A command name doubles as a file name: letters, digits, dots, dashes and underscores, no leading dash. */
const PROMPT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface PromptTemplateInfo {
  name: string;
  description: string;
  argumentHint?: string;
  content: string;
  filePath: string;
  mtimeMs: number;
}

export interface PromptTemplateInput {
  name: string;
  description?: string;
  argumentHint?: string;
  content: string;
}

/** A mutation's answer: the saved template, or the status and message that refused it. */
export type PromptMutationResult =
  | { ok: true; template: PromptTemplateInfo }
  | { ok: false; status: number; error: string; code?: string };

/** Where Settings › Prompt Templates manages files: pi's own global prompt directory. */
export function globalPromptsDir(): string {
  return join(getAgentDir(), "prompts");
}

function underDir(filePath: string, dir: string): boolean {
  return filePath === dir || filePath.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);
}

/**
 * The global prompt templates, newest first. pi's own loader parses the files,
 * so what the panel shows is what a session expands; anything not under the
 * global prompts directory (a project template, a settings `prompts` path) is
 * left out until a later version manages those scopes.
 */
export async function listPromptTemplates(): Promise<PromptTemplateInfo[]> {
  const dir = globalPromptsDir();
  const loader = new DefaultResourceLoader({
    // A cwd whose .pi/prompts does not exist, so only the global directory loads.
    cwd: dir,
    agentDir: getAgentDir(),
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();
  const { prompts } = loader.getPrompts();
  return prompts
    .filter((prompt) => underDir(prompt.filePath, dir))
    .map((prompt) => ({
      name: prompt.name,
      description: prompt.description,
      ...(prompt.argumentHint ? { argumentHint: prompt.argumentHint } : {}),
      content: prompt.content,
      filePath: prompt.filePath,
      mtimeMs: statSync(prompt.filePath).mtimeMs,
    }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
}

/** The field limits, or null when the input satisfies them. */
function validateTemplateInput(input: {
  name?: unknown;
  description?: unknown;
  argumentHint?: unknown;
  content?: unknown;
}): string | null {
  if (typeof input.name !== "string" || !input.name.trim()) return "Name is required";
  const name = input.name.trim();
  if (name.length > PROMPT_NAME_MAX_LENGTH) return `Name must be ${PROMPT_NAME_MAX_LENGTH} characters or fewer`;
  if (!PROMPT_NAME_PATTERN.test(name)) return "Name may only contain letters, digits, dots, dashes and underscores";
  if (typeof input.content !== "string" || !input.content.trim()) return "Content is required";
  if (input.content.trim().length > PROMPT_CONTENT_MAX_LENGTH) return `Content must be ${PROMPT_CONTENT_MAX_LENGTH.toLocaleString("en-US")} characters or fewer`;
  if (input.description !== undefined && typeof input.description !== "string") return "Description must be text";
  if (typeof input.description === "string" && input.description.length > PROMPT_DESCRIPTION_MAX_LENGTH) return `Description must be ${PROMPT_DESCRIPTION_MAX_LENGTH} characters or fewer`;
  if (input.argumentHint !== undefined && typeof input.argumentHint !== "string") return "Argument hint must be text";
  if (typeof input.argumentHint === "string" && input.argumentHint.length > PROMPT_ARGUMENT_HINT_MAX_LENGTH) return `Argument hint must be ${PROMPT_ARGUMENT_HINT_MAX_LENGTH} characters or fewer`;
  return null;
}

/** The file pi writes by hand: a frontmatter block carrying only the keys pi reads, then the body. */
function renderTemplateFile(input: PromptTemplateInput): string {
  const frontmatter: string[] = [];
  const description = input.description?.trim();
  const argumentHint = input.argumentHint?.trim();
  if (description) frontmatter.push(`description: ${JSON.stringify(description)}`);
  if (argumentHint) frontmatter.push(`argument-hint: ${JSON.stringify(argumentHint)}`);
  const body = `${input.content.trimEnd()}\n`;
  if (frontmatter.length === 0) return body;
  return `---\n${frontmatter.join("\n")}\n---\n\n${body}`;
}

function describe(template: Omit<PromptTemplateInfo, "mtimeMs">): PromptTemplateInfo {
  return { ...template, mtimeMs: statSync(template.filePath).mtimeMs };
}

function templatePath(name: string): string {
  return join(globalPromptsDir(), `${name}.md`);
}

/**
 * A save's precondition: the file the panel loaded must be the one on disk,
 * so an edit made outside pi-web (the CLI, an editor) is not overwritten blind.
 */
function stalenessRefusal(filePath: string, baseMtimeMs: unknown): { status: number; error: string; code?: string } | null {
  if (typeof baseMtimeMs !== "number" || !Number.isFinite(baseMtimeMs)) {
    return { status: 400, error: "baseMtimeMs must be a number" };
  }
  if (!existsSync(filePath)) return { status: 404, error: "Prompt template not found", code: "not_found" };
  if (statSync(filePath).mtimeMs !== baseMtimeMs) return { status: 409, error: "Prompt template changed on disk", code: "stale" };
  return null;
}

export async function createPromptTemplate(input: PromptTemplateInput): Promise<PromptMutationResult> {
  const invalid = validateTemplateInput(input);
  if (invalid) return { ok: false, status: 400, error: invalid };
  const name = (input.name as string).trim();
  const filePath = templatePath(name);
  if (existsSync(filePath)) return { ok: false, status: 409, error: `A template named "${name}" already exists`, code: "exists" };
  mkdirSync(globalPromptsDir(), { recursive: true });
  writeFileSync(filePath, renderTemplateFile({ ...input, name }), "utf8");
  return { ok: true, template: describe({ name, description: input.description?.trim() ?? "", ...(input.argumentHint?.trim() ? { argumentHint: input.argumentHint.trim() } : {}), content: input.content.trim(), filePath }) };
}

/** Saves a template's fields, and renames it when `newName` differs from `name`. */
export async function savePromptTemplate(
  input: PromptTemplateInput & { newName?: string; baseMtimeMs?: unknown },
): Promise<PromptMutationResult> {
  const invalid = validateTemplateInput(input);
  if (invalid) return { ok: false, status: 400, error: invalid };
  if (input.newName !== undefined && (typeof input.newName !== "string" || !input.newName.trim())) {
    return { ok: false, status: 400, error: "Name is required" };
  }
  const name = (input.name as string).trim();
  const filePath = templatePath(name);
  const stale = stalenessRefusal(filePath, input.baseMtimeMs);
  if (stale) return { ok: false, ...stale };

  let targetName = name;
  let targetPath = filePath;
  if (input.newName !== undefined) {
    const newName = (input.newName as string).trim();
    if (newName.length > PROMPT_NAME_MAX_LENGTH || !PROMPT_NAME_PATTERN.test(newName)) {
      return { ok: false, status: 400, error: validateTemplateInput({ ...input, name: newName }) ?? "Invalid name" };
    }
    targetName = newName;
    targetPath = templatePath(newName);
    if (newName !== name && existsSync(targetPath)) {
      return { ok: false, status: 409, error: `A template named "${newName}" already exists`, code: "exists" };
    }
  }

  mkdirSync(globalPromptsDir(), { recursive: true });
  writeFileSync(targetPath, renderTemplateFile({ ...input, name: targetName }), "utf8");
  if (targetPath !== filePath) unlinkSync(filePath);
  return {
    ok: true,
    template: describe({
      name: targetName,
      description: input.description?.trim() ?? "",
      ...(input.argumentHint?.trim() ? { argumentHint: input.argumentHint.trim() } : {}),
      content: (input.content as string).trim(),
      filePath: targetPath,
    }),
  };
}

export async function deletePromptTemplate(input: { name?: unknown; baseMtimeMs?: unknown }): Promise<PromptMutationResult> {
  if (typeof input.name !== "string" || !input.name.trim() || !PROMPT_NAME_PATTERN.test(input.name.trim())) {
    return { ok: false, status: 400, error: "Name is required" };
  }
  const filePath = templatePath(input.name.trim());
  const stale = stalenessRefusal(filePath, input.baseMtimeMs);
  if (stale) return { ok: false, ...stale };
  unlinkSync(filePath);
  return { ok: true, template: { name: input.name.trim(), description: "", content: "", filePath, mtimeMs: 0 } };
}
