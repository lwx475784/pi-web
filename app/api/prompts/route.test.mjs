import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(), "pi-web-prompts-route-"));
const agentDir = join(root, "agent");
const promptsDir = join(agentDir, "prompts");
const home = join(root, "home");
await mkdir(home, { recursive: true });
await mkdir(promptsDir, { recursive: true });
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousHome = process.env.HOME;
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.HOME = home;

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { GET, POST, PUT, DELETE } = await jiti.import("./route.ts");

after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await rm(root, { recursive: true, force: true });
});

async function writeTemplate(name, body, when = Date.now() / 1000) {
  const filePath = join(promptsDir, `${name}.md`);
  await writeFile(filePath, body);
  await utimes(filePath, when, when);
  return filePath;
}

function request(method, handler, body) {
  return handler(new Request("http://localhost/api/prompts", {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  }));
}

const get = () => request("GET", GET);
const post = (body) => request("POST", POST, body);
const put = (body) => request("PUT", PUT, body);
const del = (body) => request("DELETE", DELETE, body);

test("GET lists the global prompt templates with their name, description and mtime, newest first", async () => {
  await writeTemplate("older", "---\ndescription: first\n---\n\nolder body\n", 1_000);
  await writeTemplate("newer", "---\ndescription: second\nargument-hint: \"[focus]\"\n---\n\nnewer body\n", 2_000);
  // A nested folder and a non-Markdown file are not templates, as in pi.
  await mkdir(join(promptsDir, "nested"), { recursive: true });
  await writeFile(join(promptsDir, "nested", "deep.md"), "---\ndescription: deep\n---\n");
  await writeFile(join(promptsDir, "notes.txt"), "not a template");

  const response = await get();
  assert.equal(response.status, 200);
  const { templates } = await response.json();
  assert.deepEqual(templates.map((template) => template.name), ["newer", "older"]);
  assert.equal(templates[0].description, "second");
  assert.equal(templates[0].argumentHint, "[focus]");
  assert.equal(templates[0].content, "newer body");
  assert.equal(templates[0].filePath, join(promptsDir, "newer.md"));
  assert.ok(templates[0].mtimeMs > 0);
});

test("GET answers an empty list when the prompts directory is missing", async () => {
  await rm(promptsDir, { recursive: true, force: true });
  const response = await get();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { templates: [] });
  await mkdir(promptsDir, { recursive: true });
});

test("POST refuses a template whose name or content breaks the limits", async () => {
  const valid = { name: "review", content: "Review the code." };
  const bad = [
    { ...valid, name: "" },
    { ...valid, name: "has space" },
    { ...valid, name: "../escape" },
    { ...valid, name: "x".repeat(65) },
    { ...valid, name: "-leading-dash" },
    { ...valid, content: "" },
    { ...valid, content: "   \n  " },
    { ...valid, content: "x".repeat(60_001) },
    { ...valid, description: "d".repeat(201) },
    { ...valid, argumentHint: "h".repeat(61) },
  ];
  for (const body of bad) {
    const response = await post(body);
    assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body).slice(0, 60)}`);
  }
});

test("POST writes a template that GET loads back, and refuses a duplicate name", async () => {
  const created = await post({
    name: "deploy-check",
    description: "Check the deployment steps",
    argumentHint: "[env]",
    content: "Deploy to $1 and verify $ARGUMENTS.",
  });
  assert.equal(created.status, 200);
  const { template } = await created.json();
  assert.equal(template.name, "deploy-check");
  assert.equal(template.description, "Check the deployment steps");
  assert.equal(template.argumentHint, "[env]");
  assert.equal(template.content, "Deploy to $1 and verify $ARGUMENTS.");

  const onDisk = await readFile(join(promptsDir, "deploy-check.md"), "utf8");
  assert.match(onDisk, /^---\n/);
  assert.match(onDisk, /description: /);
  assert.match(onDisk, /Deploy to \$1 and verify \$ARGUMENTS\./);

  const duplicate = await post({ name: "deploy-check", content: "Another body." });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).code, "exists");
});

test("PUT saves over a stale file with 409 and updates the template otherwise", async () => {
  await writeTemplate("review", "Original body\n");
  const listed = await (await get()).json();
  const base = listed.templates.find((item) => item.name === "review");
  assert.ok(base);

  const stale = await put({ name: "review", baseMtimeMs: base.mtimeMs, content: "Changed body\n" });
  assert.equal(stale.status, 200);
  // pi's parser trims the body, so the saved template reads back without its trailing newline.
  assert.equal((await stale.json()).template.content, "Changed body");
  assert.equal(await readFile(join(promptsDir, "review.md"), "utf8"), "Changed body\n");

  // The file changed under us since the panel loaded it: the save is refused.
  await writeFile(join(promptsDir, "review.md"), "Edited outside\n");
  const conflict = await put({ name: "review", baseMtimeMs: base.mtimeMs, content: "My save\n" });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, "stale");
  assert.equal(await readFile(join(promptsDir, "review.md"), "utf8"), "Edited outside\n");
});

test("PUT renames a template and refuses a name another template holds", async () => {
  await writeTemplate("alpha", "Alpha body\n");
  await writeTemplate("beta", "Beta body\n");
  const listed = await (await get()).json();
  const alpha = listed.templates.find((item) => item.name === "alpha");

  const renamed = await put({ name: "alpha", newName: "gamma", baseMtimeMs: alpha.mtimeMs, content: "Alpha body\n" });
  assert.equal(renamed.status, 200);
  assert.equal((await renamed.json()).template.name, "gamma");
  assert.equal(await readFile(join(promptsDir, "gamma.md"), "utf8"), "Alpha body\n");
  await assert.rejects(() => readFile(join(promptsDir, "alpha.md"), "utf8"));

  const clash = await put({ name: "gamma", newName: "beta", baseMtimeMs: (await (await get()).json()).templates.find((t) => t.name === "gamma").mtimeMs, content: "x\n" });
  assert.equal(clash.status, 409);
  assert.equal((await clash.json()).code, "exists");
});

test("PUT and DELETE answer 404 for a template that is gone", async () => {
  const missing = { name: "ghost", content: "x\n", baseMtimeMs: 1 };
  assert.equal((await put(missing)).status, 404);
  const deleted = await del(missing);
  assert.equal(deleted.status, 404);
  assert.equal((await deleted.json()).code, "not_found");
});

test("DELETE removes the file and refuses a stale mtime", async () => {
  await writeTemplate("trash-me", "Bye\n");
  const base = (await (await get()).json()).templates.find((item) => item.name === "trash-me");

  const stale = await del({ name: "trash-me", baseMtimeMs: base.mtimeMs - 1 });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "stale");
  assert.equal(await readFile(join(promptsDir, "trash-me.md"), "utf8"), "Bye\n");

  const deleted = await del({ name: "trash-me", baseMtimeMs: base.mtimeMs });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { success: true });
  await assert.rejects(() => readFile(join(promptsDir, "trash-me.md"), "utf8"));
});