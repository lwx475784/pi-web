# Pi Web

Pi Web hosts coding-agent sessions for user-selected projects while keeping the web server's runtime concerns separate from project work.

## Language

**Host Runtime Environment**:
The environment owned by the Pi Web server and its framework runtime.
_Avoid_: Project environment, shell environment

**Project Command Environment**:
The environment presented to a command that Pi Web runs on behalf of a user-selected project.
_Avoid_: Host environment, inherited environment

**Built-in Project Shell**:
A shell entry point owned and operated by Pi Web for commands associated with a project.
_Avoid_: Extension shell, arbitrary child process

**Prompt Enhancement**:
The operation that hands the composer's current draft to a model for a one-shot rewrite, streamed back into the draft. It runs beside the session, never inside its timeline.
_Avoid_: Rewrite, polish

**Input Prediction**:
A background suggestion of the user's next sentences, shown as hold-to-send chips below the last reply after a turn ends. Distinct from the composer's file and command completion, which predicts tokens, not sentences.
_Avoid_: Autocomplete, completion

**Turn**:
One user prompt and everything the agent does in response, up to the next user prompt. A **Turn** opens at its anchor: a user message, or a message that started a run on its own.
_Avoid_: Round, exchange, message

**ChatMinimap**:
The contents rail beside the transcript: one node per loaded **Turn**, numbered from the branch's first turn, letting the reader jump to any loaded turn.
_Avoid_: Outline, scrollbar, index

**History Page**:
A batch of older **Turn**s loaded at once when the reader moves toward the start of the transcript. A page never splits a **Turn**.
_Avoid_: Batch, chunk, page size

**Work Process Level**:
The per-browser reading setting that decides how much of a turn's process the transcript shows: **Simple** hides it, **Standard** folds it into Process details, **Detailed** gives every step its own row. The three levels are 简洁 / 标准 / 详细 (Simple / Standard / Detailed).
_Avoid_: Agent steps, Timeline level, chat detail

**Prompt Template**:
A Markdown file in a pi prompt directory that becomes a reusable `/` slash command. Its name is the filename, its description and argument hint are frontmatter, and its placeholders are positional arguments (`$1`, `$ARGUMENTS`). Pi Web's Settings manages these files; it keeps no separate template store of its own.
_Avoid_: Snippet, macro, canned reply, 模板库

**使用台账（Usage Ledger）**:
The persistent per-command count of how often slash commands — skills, prompt templates, extension commands — have been used, explicitly or implicitly, across every session. A pi plugin is its single writer; Pi Web and other hosts only read it to rank commands.
_Avoid_: usage stats, 计数器, 命中率

**Haptic Charge-and-Release**:
The tactile pattern of a press-and-hold control: the hold ramps vibration strength toward the action's threshold (the charge), and completing or tapping the control answers with a distinct confirm pulse (the release confirm). A cancelled hold answers with nothing.
_Avoid_: Haptic buzz, rumble feedback

**Spacing Scale (间距刻度)**:
The `--space-N` custom properties in `app/globals.css`: every `padding`, `margin` and `gap` value in the product, each a multiple of 4 px and named by its pixel value, assigned by Gestalt proximity so that inside a group is always tighter than between groups (ADR 0012). A raw px in a spacing declaration is a review comment unless it sits in one of the commented exception categories (optical 1 px, hit-geometry negatives, device metrics, em prose rhythm).
_Avoid_: ad-hoc spacing, hand-tuned gaps, 魔法数字
