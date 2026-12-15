import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { stripMarkdown } = await jiti.import("./markdown-plain-text.ts");

test("drops Markdown syntax and keeps the readable text", () => {
  const text = "# Title\n\nSome **bold** and *italic* and `code` and [a link](https://example.com).\n";
  const plain = stripMarkdown(text);
  assert.equal(plain.includes("#"), false, "heading marker goes");
  assert.equal(plain.includes("**"), false, "emphasis goes");
  assert.match(plain, /Title/);
  assert.match(plain, /bold/);
  assert.match(plain, /a link/);
  assert.equal(plain.includes("https://example.com"), false, "the link target goes, its label stays");
});

test("keeps code block contents as written", () => {
  const plain = stripMarkdown("Before\n\n```js\nconst x = 1;\n```\n");
  assert.match(plain, /const x = 1;/);
  assert.equal(plain.includes("```"), false);
});

test("renders a GFM table as pipe rows and a task list with its boxes", () => {
  const plain = stripMarkdown("| a | b |\n| :-- | --: |\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n");
  assert.match(plain, /\| a \| b \|/);
  assert.match(plain, /\| 1 \| 2 \|/);
  assert.match(plain, /\[x\] done/);
  assert.match(plain, /\[ \] todo/);
});

test("keeps block line spacing", () => {
  // Two separate blocks (a list), not one soft-wrapped paragraph.
  const plain = stripMarkdown("- one\n- two\n");
  assert.match(plain, /one\ntwo/);
  const spaced = stripMarkdown("# Head\n\nBody\n");
  assert.match(spaced, /Head\n+Body/);
});

test("an image contributes its alt text", () => {
  const plain = stripMarkdown("see ![a chart](chart.png) now\n");
  assert.match(plain, /see a chart now/);
  assert.equal(plain.includes("chart.png"), false);
});