# 0001 No code comments

Status: accepted, 2026-11-24

## Context

This tree held 6,178 comments over 6,616 lines, about 7% of its TypeScript:

- 5,535 were `// Arrange`, `// Act` and `// Assert` markers.
- 446 restated a name, a type or a test title.
- 154 recorded a decision the code could not show.
- 28 excused a shortcut.
- 15 were directives a tool reads.

A comment that excuses a shortcut gets copied with the code around it, and one that
restates the code goes stale without failing anything.

## Decision

A `.ts` or `.tsx` file holds no comment. The two directives a tool reads stay:
`biome-ignore`, with its reason, and `@ts-expect-error`.

What a comment used to carry goes elsewhere:

- What the code does goes in its names, its types and its tests.
- Why a choice was made, where the code cannot show it, goes in an ADR in this
  directory, one per topic.
- A known shortcut is an issue, not a note beside the shortcut.
- A test's phases are separated by a blank line.

`scripts/no-comments.test.ts` enforces it. It is a test and not a Biome plugin because a
plugin matches syntax nodes and a comment is not one.

## Consequences

- The root `CLAUDE.md`'s Comments section does not apply in this tree, and an exported
  helper gets no TSDoc.
- `src/routeTree.gen.ts` is generated and is not checked.
- The `Makefile`, `pnpm-workspace.yaml` and the headers of `lint/*.grit` are tool
  configuration and keep their comments.
- An ADR names the file it governs. When that file moves or the decision changes, the
  ADR changes in the same pull request.
