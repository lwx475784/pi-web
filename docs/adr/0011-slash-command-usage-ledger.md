# 0011 — Slash-command usage is counted by a pi plugin; Pi Web is a read-only consumer

Pi Web wants to rank slash commands (skills, prompt templates, extension commands) by how often they are used. The count has to survive across hosts — pi CLI and Pi Web both run sessions — and the extension-compatibility red line (AGENTS.md) forbids Pi-Web-only fields in the extension API. Decision: a **pi plugin** is the single writer of a **Usage Ledger** (`~/.pi/agent/command-usage.json`, with a `version` field); Pi Web and any other ADE only read it for sorting and display. The same counts therefore accrue whether the user runs pi in a terminal or in Pi Web.

## Decision details

- **Scope**: global, not per-project. Skills and templates are mostly `~/.pi/agent/skills`-style global resources; per-cwd buckets would dilute the signal.
- **What is counted**: explicit invocations seen on the `input` event (skills, prompt templates) plus implicit skill use (assistant `read` tool calls hitting `.../skills/<name>/SKILL.md`), merged into one count per command. Only `source: "interactive"` input counts; side-chat and RPC prompts do not.
- **Pi Web builtins** (`/compact`, `/side`, `/name`, …) are not counted: they never pass through pi's `prompt()`.
- **Backfill**: the plugin scans `~/.pi/agent/sessions/**/*.jsonl` once on first start and merges history into the ledger, keeping Pi Web's read-only boundary intact.
- **Extension-command blind spot accepted**: extension-registered commands do not fire `input` (docs/extensions.md), so they count 0 and sink to the bottom. If this proves important, extensions may self-report later; the schema reserves room for it.
- **Consumer contract**: documentation plus the `version` field only. No shared CLI or package until a second real consumer exists.
- **Multi-machine**: each machine keeps its own ledger; the plugin does no sync or merge — last writer wins.

## Considered Options

- **Pi Web computes counts from session files on demand.** Rejected: 1.2 GB+ of JSONL, rescanned forever, and counts from pi CLI sessions would be missed unless Pi Web re-implemented detection — i.e. the same logic in two hosts.
- **A Pi-Web-only counter store fed by an extension-API field.** Rejected: violates the extension-compatibility red line and loses CLI-side usage.
- **Per-project (cwd) scoping.** Rejected: dilutes counts for global resources.
- **Separate explicit/implicit skill counts.** Rejected: both mean "this skill was used"; the split aids forensics, not ranking.

## Consequences

- The ledger file is plugin-owned; its schema lives in the plugin's documentation, not in Pi Web. Consumers must tolerate unknown fields and version skew.
- Sorting behavior: the slash palette keeps its source grouping and orders within each group by frequency (0-count commands sink, alphabetical); the settings lists for skills, templates, and extensions sort by frequency directly.
- The plugin's one-time backfill is an O(1.2 GB) scan; it runs once per machine.