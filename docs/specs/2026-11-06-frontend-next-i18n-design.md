# frontend-next i18n

Epic #1574. Decided by @Adam-Mould, 6 Nov 2026.

## Goal and scope

Every user-facing string in `frontend-next` goes through Lingui, and every number and date
through the active locale. Launch (4 Dec) ships `en-GB` only. Indonesian follows soon
after, so adding a locale must be a catalogue, a loader and a switcher, not a refactor.

Out of scope: a second locale, locale detection, the language switcher, backend
localisation, RTL testing, and the translation script.

## Decisions

1. **Library: Lingui 6 (MIT),** with its native Vite macro transform
   (`lingui({ macroTransform: true })`), so no Babel or SWC. Rejected: Paraglide and
   react-i18next (keyed messages, not inline English); gt-react and Intlayer (translation
   built around a paid or hosted service).
2. **Call sites:** `` t`Run solve` `` from `useLingui()` (`@lingui/react/macro`) for every
   plain string, attributes included. `<Trans>` only where the message holds markup.
   `plural` / `<Plural>` for counts.
3. **The English text is the message's ID.** No hand-written keys. Editing English makes
   a new message and obsoletes its translations. `context` only where a translator needs
   it.
4. **Catalogues are PO,** at `src/locales/<locale>/messages.po`, without line numbers so
   that moving code does not make them stale.
5. **Formatting follows the UI locale,** through Lingui's `i18n.number()` and
   `i18n.date()`, which cache their `Intl` formatters. No locale passed to `Intl` by hand
   and no month-name arrays: `en-GB` shows "Sept".
6. **CI:** `make lint` runs `lingui check sync`, so a string that is not extracted fails.
   No lint for unwrapped strings; it would need ESLint beside Biome.
7. **RTL:** logical CSS properties only (`ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-`), so
   shadcn's RTL support keeps working. No RTL testing until an RTL locale exists.
8. **Backend text,** such as a problem's `detail`, is shown as received. The backend owns
   its localisation.

## Left to the Indonesian work

- Load each locale's catalogue with a dynamic import, and list the supported locales once,
  in `lingui.config.ts`.
- Choose the locale: a saved choice in `localStorage`, then `navigator.languages`, then
  `en-GB`. No locale in the URL.
- The language switcher. It also sets `Accept-Language` on API requests from the active
  locale, so an in-app choice beats the browser's.
- The backend localises the text it returns, reading `Accept-Language`.
