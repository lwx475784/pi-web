# 0012 — All spacing comes from a 4 px-multiple token scale, assigned by Gestalt proximity

Pi Web's layout spacing had grown by hand: hundreds of raw `padding` / `margin` / `gap` values in `app/*.css`, the two CSS modules and component inline styles, on a 1–3 px grid (2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15, 18 px…). Nothing encoded *why* one gap was bigger than another, so related elements could sit further apart than the boundaries around them. Decision: one spacing scale, tokenised as CSS custom properties, with every value assigned by the logical relationship it separates.

## Decision details

- **The scale** (`app/globals.css`, `:root`): `--space-4` … `--space-64`, every token a multiple of 4 px, each named by its pixel value so the system is auditable by name. Tailwind v4's dynamic spacing (`p-2` = 8 px) already sits on the same grid; half-step utilities (`gap-1.5`, `px-2.5`) were removed where they appeared.
- **Assignment follows Gestalt proximity**: spacing grows with logical distance, so *inside a group is always smaller than between groups*:
  - `--space-4` — inside one control: an icon and its label, a chip's inline padding.
  - `--space-8` — between siblings inside one group: toolbar keys, a field's label and its input, chips in a row.
  - `--space-12` — a group's own padding; the smallest between-group gap.
  - `--space-16` — between groups inside one panel or section.
  - `--space-20` — between the sections of one page.
  - `--space-24` — dialog and page padding; between major sections.
  - `--space-32` and above — region gutters, page-level separations.
- **Rounding of legacy values**: nearest scale step. Ties (6, 10, 14, 18, 22 px…) resolve by role: padding rounds down (keeps the product's density), margin and gap round up (keeps separations readable). 1–3 px collapse to 4 px; a gap never rounds to 0.
- **Off-scale exceptions stay raw, each commented at its site**: 1 px optical chip padding; negative hit-geometry margins (the row-action buttons' 2 px hit-box overshoot, ±1 px border overlaps, the resize handle's centring, the minimap's −34 px track offset); the 59 px iOS status-bar fallback in `max(… , env(safe-area-inset-*))`; em-based prose rhythm in the markdown styles. Sizes (`height`, `width`, `font-size`, `border-radius`, row-height tokens) are not spacing and stay out of the scale.
- **Inline styles use the same tokens**: React style objects reference `var(--space-N)`; computed indents (the file tree's depth) become `calc()` over tokens.
- **Alignment arithmetic moved with the scale**: the session tree's insets are tokens now (`--session-tree-inset-left: var(--space-8)`), and the constants the tests add up (chevron column, text column, the files head's picker alignment) were recomputed and the CSS-parsing tests updated with them.

## Considered Options

- **Keep hand-tuned values, token only what repeats.** Rejected: the point of the system is that *no* value is chosen by eye any more; a partial scale leaves the 3 px/5 px/6 px noise that made hierarchy unreadable.
- **An index-based scale (`--space-1`…`--space-10`) instead of pixel names.** Rejected: `--space-8` meaning 8 px is self-documenting and makes "multiple of 4" checkable by grep; indices would need a lookup table and would collide with Tailwind's own `space-*` utilities' numbering.
- **Semantic role tokens (`--space-group`, `--space-section`) as the primary names.** Rejected for now: two vocabularies for one step invite drift; the role table lives in the scale's comment and here. Add aliases only if a second axis (density themes, for instance) ever appears.
- **A 5-px base grid.** Rejected: the request and the industry default (Material, Radix, Tailwind) are 4 px, and every existing row-height token is already a multiple of 4.

## Consequences

- Visual density shifts a little everywhere: 6 px paddings become 4 or 8 px, 10 px gaps become 8 or 12 px. That is the system working, not a regression; screens that look wrong are evidence of a mis-assigned step, fixed at the assignment.
- `app/*.test.mjs` and the component tests that parse CSS values resolve `var(--space-N)` through their helpers; new spacing assertions must go through the same resolution, never raw `px` regexes.
- The sidebar's documented alignment lines changed: the chevron column sits 12 px in and the text column 28 px in (was 11 px / 26 px); `docs/agents/session-sidebar.md` carries the new numbers.
- New UI takes spacing from the scale only; a raw px in a diff is a review comment unless it is one of the commented exception categories.
- `app/spacing-scale.test.mjs` is the guardrail: it fails on any spacing declaration whose value holds a raw px outside the exception set (`0px`, `1px`, `2px`, `59px`, negatives) or a bare number over 1, and on any `var(--space-N)` off the scale. Standalone HTML surfaces (`public/offline.html`, the `app/api/files/**` preview) are outside it by nature; the web-card shell is inside, because its shell defines the scale for its own iframe.
