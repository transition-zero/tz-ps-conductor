Owner: @Adam-Mould

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-11-06-frontend-next-i18n-design.md`; after that the spec is, and
this body links to it.

## Goal and scope

`frontend-next` is i18n-ready from its first component: every user-facing string goes
through a translation library, and every number and date through the active locale.
Launch (4 Dec) ships `en-GB` only. Indonesian follows shortly after launch, and adding it
should be a catalogue and a switcher, not a refactor. European locales may follow.

Out of scope: a second locale, the language switcher, translating backend text,
RTL testing, and the translation script (AI-drafted, reviewed by native speakers).

## Why this is not trivial

- No i18n library exists anywhere in the repo. `frontend/` hard-codes `en-GB` into `Intl`
  (`frontend/src/lib/format-number.ts:1-2`), hand-rolls plurals
  (`frontend/src/lib/format-number.ts:14`) and keeps its own month names to avoid
  `en-GB`'s "Sept" (`frontend/src/lib/format-date.ts:1`). None of that ports.
- The UI shows English text written by the backend: problem `detail`
  (`frontend/src/features/forms/problem.ts:23`), capability `detail`
  (`frontend/src/features/capabilities/history-note.tsx:14`), run failure messages and
  field `display_name`.
- `frontend-next/CLAUDE.md` asks for a package only when the platform cannot do the job,
  and for tools set up close to their official quick start
  (`frontend-next/CLAUDE.md:32-39` on the scaffold branch).
- `frontend-next/` exists only on the scaffold branch (#1560, PR #1566), so this work
  stacks on it.

Prior research: the June 2026 spike for Scenario Builder v3 (Notion, "SPIKE: Investigate
i18n solutions for frontend") recommended Lingui for its inline-extraction authoring. A
re-check on 6 Nov 2026 found Lingui 6.9+ ships a native Rust macro transform in its Vite
plugin, which removes the spike's main objection (a Babel or SWC step).

## Decisions

All decisions below were answered by @Adam-Mould in a design session on 6 Nov 2026.

### 1. Library and call-site style — **Decided**

- **Option A: Lingui 6 (MIT).** English written inline, extracted by its CLI; native
  Vite macro transform (`macroTransform: true`), no Babel or SWC.
- **Option B: Paraglide JS 3.** Typed `m.key()` functions; keyed, not inline. 3.0 shipped 3 Nov.
- **Option C: react-i18next.** Keyed `t('solve.run')`; the pattern the spike set out to leave.
- **Ruled out:** gt-react and Intlayer (translation workflow built around a paid or
  hosted service; the requirement is open-source, free, MIT).

**Decided:** A. Plain strings are `` t`Run solve` `` from `useLingui()`
(`@lingui/react/macro`), including attributes. `<Trans>` only where a message holds
markup (`<Trans>Read the <Link>guide</Link></Trans>`). `plural` / `<Plural>` for counts.

### 2. Message identity — **Decided**

**Decided:** the English text is the ID (Lingui's generated hash). Editing English makes
a new message and obsoletes its translations. `context` only where a translator needs it
("Run" the verb versus the noun). No hand-written keys.

### 3. Catalogue format — **Decided**

**Decided:** PO, one file per locale at `frontend-next/src/locales/<locale>/messages.po`.
It carries source references, `context` and translator comments, and suits an AI script,
human review and any TMS.

### 4. How the locale is chosen — **Decided**

**Decided:** no locale in the URL. Match `navigator.languages` against the supported
locales; an explicit choice saved in `localStorage` overrides it; fallback `en-GB`. The
language switcher ships with Indonesian, not at launch.

### 5. Formatting locale — **Decided**

**Decided:** the UI locale drives `Intl` formatting too (Indonesian UI shows `1.234,5`,
English UI `1,234.5`). Formatters live in `src/ui/lib/format.ts` on `Intl.*` and read the
locale from `useLingui()`. No custom month arrays: `en-GB` shows "Sept".

### 6. Backend text — **Decided**

**Decided:** the backend localises the text it returns; the frontend shows `detail` as
received and does not work around it. The backend reads `Accept-Language`, which browsers
send already. The frontend sends nothing extra now; when the switcher ships, the SDK
client sets `Accept-Language` from the active locale so an in-app choice wins.
Backend localisation is later work, recorded in the spec.

### 7. What CI enforces — **Decided**

**Decided:** `make check` fails when `lingui extract` would change the committed
`en-GB` catalogue. No lint for unwrapped strings (it would need ESLint beside Biome).

### 8. RTL — **Decided**

**Decided:** use logical CSS properties only (`ms-`/`me-`/`ps-`/`pe-`/`start-`/`end-`,
never `ml-`/`mr-`/`pl-`/`pr-`/`left-`/`right-`) so shadcn's RTL support keeps working. No
RTL testing until an RTL locale is added.

### 9. Where it lives — **Decided**

**Decided:** `lingui.config.ts` at the `frontend-next/` root; `I18nProvider` and locale
detection set up from `src/main.tsx`; catalogues in `src/locales/`; formatters in
`src/ui/lib/format.ts`. `src/ui` components may call `t` (an npm import, not a
cross-layer one).

## Changes by package

- `frontend-next/`: Lingui dependencies and Vite plugin; `lingui.config.ts`; the
  provider and locale detection; `src/locales/en-GB/messages.po`; `src/ui/lib/format.ts`;
  the stale-catalogue check in `make check` and CI; the existing scaffold strings
  wrapped; rules added to `frontend-next/CLAUDE.md` (call-site style, IDs, formatters,
  logical CSS properties, backend text).
- `docs/specs/`: `2026-11-06-frontend-next-i18n-design.md`.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A wrapped string renders from the compiled `en-GB` catalogue | Vitest: render a component inside the app's provider, assert the text |
| Locale negotiation: saved choice, then `navigator.languages`, then `en-GB` | Vitest on the detection function with stubbed `navigator.languages` and `localStorage` |
| Formatters follow the locale | Vitest: `id` gives `1.234,5`, `en-GB` gives `1,234.5`; a date in `en-GB` gives `26 Sept 2026` |
| A new unextracted string fails CI | Run `make check` after adding an unwrapped `t` string without extracting; it fails, then passes once extracted |

## Sub-issues

1. #1575 frontend-next: i18n-ready setup with Lingui
