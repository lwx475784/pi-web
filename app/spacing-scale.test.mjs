// The guardrail for ADR 0012: every spacing declaration takes its values
// from the --space-* scale. A raw px that is not one of the documented
// off-scale exceptions turns this test red, so drift cannot come back one
// component at a time.
//
// A spacing declaration is padding/margin/gap (and their longhands). Its
// value may contain:
//   - var(--space-N) with N on the scale, alone or inside calc/max/min/clamp
//   - 0, auto, inherit, unset; 0px (a var() fallback), env()
//   - the off-scale exceptions, commented at their sites: 1px optical chip
//     padding, 2px hit-box overshoot, the 59px iOS status-bar fallback, and
//     negative margins (hit geometry and border overlaps, never separation)
//   - em/rem/% rhythm (prose), and ${…} interpolations (computed geometry)
// Anything else — a new 5px, 7px, 10px, or a bare positive number — fails.
//
// Standalone HTML surfaces are outside the scale by nature (they cannot see
// the app's :root): public/offline.html and the file preview in
// app/api/files/**. lib/web-card-shell.ts is inside: its shell defines the
// scale for its own iframe.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SCALE = new Set([4, 8, 12, 16, 20, 24, 32, 40, 48, 64]);
const EXCEPTION_PX = new Set(["0px", "1px", "2px", "59px", "58px"]); // 58px: the toast line height the notice close button centres on (upstream geometry)

const CSS_FILES = [
  "app/globals.css",
  "app/sidebar.css",
  "app/sidebar-menu.css",
  "app/settings.css",
  "app/debug-panel.css",
  "app/system-panels.css",
  "app/session-info.css",
];

function moduleCssFiles() {
  return readdirSync("components")
    .filter((name) => name.endsWith(".module.css"))
    .map((name) => join("components", name));
}

function codeFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (name === "node_modules" || name === "__fixtures__") continue;
      if (dir === "app" && name === "api") continue; // the standalone preview document
      codeFiles(path, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) {
      // The pick script runs inside a shadow root in an arbitrary page; it cannot
      // see the app's tokens, so its styles are a standalone surface by nature.
      if (path === "lib/html-preview-pick.ts") continue;
      out.push(path);
    }
  }
  return out;
}

const CODE_FILES = ["components", "hooks", "lib", "app"].flatMap((dir) => codeFiles(dir));

/** Strip CSS comments and whole-line JS comments; keep positions out of the report. */
function withoutComments(text, isCss) {
  if (isCss) return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .split("\n")
    .map((line) => (/^\s*(\/\/|\*)/.test(line) ? line.replace(/[^\s/]/g, " ") : line))
    .join("\n");
}

const DECL = /((?:row-gap|column-gap|padding|margin|gap)(?:(?:-top|-bottom|-left|-right|-inline|-block|-start|-end)+)?)\s*:\s*/g;

/** One declaration's value: up to the depth-0 comma, semicolon, brace or line end. In an object
    literal the comma ends the property; in CSS the semicolon does. */
function valueAt(text, from) {
  let depth = 0;
  let i = from;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0 && (ch === "," || ch === ";" || ch === "}" || ch === "\n")) break;
  }
  return text.slice(from, i);
}

/** The violations in one declaration's value: raw px outside the exception set, and bare numbers over 1. */
function violationsIn(value) {
  // Computed geometry: the interpolation's own numbers are sizes or offsets, not spacing.
  let v = value.replace(/\$\{[^}]*\}/g, " 0 ");
  // Tokens, and vars with any fallback (its own numbers are counts or px zeroes), are allowed.
  v = v.replace(/var\(--[\w-]+(?:,\s*[^()]*)?\)/g, " T ");
  v = v.replace(/\d+(?:\.\d+)?(em|rem|%|vw|dvh|vh|ch|fr)\b/g, " U ");
  const bad = [];
  for (const m of v.matchAll(/-?\d+(?:\.\d+)?px/g)) {
    if (!EXCEPTION_PX.has(m[0]) && !m[0].startsWith("-")) bad.push(m[0]);
  }
  for (const m of v.matchAll(/(^|[\s,(])(-?\d+(?:\.\d+)?)(?=$|[\s,);])/g)) {
    const n = Number(m[2]);
    // 1 is the optical exception (a 1px nudge); anything positive else drifts.
    if (n > 1) bad.push(m[2]);
  }
  return bad;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

test("every spacing declaration is on the scale or in a documented exception", () => {
  const bad = [];
  const check = (text, path, isCss) => {
    const source = withoutComments(text, isCss);
    for (const m of source.matchAll(DECL)) {
      const value = valueAt(source, m.index + m[0].length);
      if (!value.trim()) continue;
      for (const violation of violationsIn(value)) {
        bad.push(`${path}:${lineOf(source, m.index)} ${m[1]}: ${value.trim()} (${violation})`);
      }
    }
  };
  for (const file of [...CSS_FILES, ...moduleCssFiles()]) check(readFileSync(file, "utf8"), file, true);
  for (const file of CODE_FILES) check(readFileSync(file, "utf8"), file, false);
  assert.deepEqual(bad, [], `off-scale spacing:\n  ${bad.join("\n  ")}`);
});

test("the scale is defined once, on the 4 px grid, and every reference resolves", () => {
  const globals = readFileSync("app/globals.css", "utf8");
  for (const n of SCALE) {
    assert.match(globals, new RegExp(`--space-${n}: ${n}px;`), `--space-${n} is defined`);
  }
  const referenced = new Set();
  for (const [text, path] of [...CSS_FILES, ...moduleCssFiles()].map((f) => [readFileSync(f, "utf8"), f])
    .concat(CODE_FILES.map((f) => [readFileSync(f, "utf8"), f]))) {
    for (const m of withoutComments(text, false).matchAll(/var\(--space-(\d+)\)/g)) referenced.add([Number(m[1]), path]);
  }
  for (const [n, path] of referenced) assert.ok(SCALE.has(n), `var(--space-${n}) in ${path} is not on the scale`);
});
