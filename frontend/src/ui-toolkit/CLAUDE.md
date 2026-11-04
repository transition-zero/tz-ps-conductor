# UI toolkit

`@transitionzero/ui/*` is this folder, through `tsconfig.json` `paths`. The design is
`docs/specs/2026-11-04-ui-toolkit-design.md`.

- **Preset `b1Z5tl0eu`** (https://ui.shadcn.com/create?preset=b1Z5tl0eu), on Base UI
  with RTL on. `frontend/components.json` is this folder's, so
  `pnpm dlx shadcn@latest add <component>` from `frontend/` writes `components/`. Never
  add a CLI component by hand. The old `src/ui` has no CLI support and stays untouched
  until it is deleted; the two coexist for the life of the redesign.
- **A component is ours once `add` writes it.** Most carry edits for the design, and
  `add --overwrite` discards them without a trace in the file, so never run it on a
  component that exists. To take an upstream fix, `add` it in a scratch project and port
  the change by hand. No file carries a header comment about its origin or its edits.
- This folder imports only itself and its npm packages. The primitives (`@base-ui/react`,
  `lucide-react`, `cmdk`, `react-resizable-panels`) are imported here only, and Biome's
  Tailwind rules are off here only.
- **A screen uses only a component whose stories are tagged `stable`.** The designer
  moves a tag from `draft` through `review` to `stable` in the published Storybook; review
  enforces the rule, and `stories.test.ts` checks only that each story carries one tag.
- **"Vite unexpectedly reloaded a test" after moving between rungs** is a stale Vite
  dependency cache, not a broken story. Delete `frontend/node_modules/.vite` and rerun;
  CI starts cold and never sees it.
