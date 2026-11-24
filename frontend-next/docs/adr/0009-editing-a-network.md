# 0009 Editing a network

Status: accepted, recorded 2026-11-24 from the code as built

The dialogs and inline edits in `src/features/networks/`, the name rules in
`src/features/forms/` and two defaults in `src/features/shell/`.

## A write names the version the person saw

A save sends `If-Match` for the version its editor opened at, or the one Reload has
read since (`use-guarded-edit.ts`, `use-stale-reload.ts`). A draft therefore never
overwrites a change the person has not seen.

- A dialog's form works on what that version holds, taken when the dialog opens and
  replaced only by Reload. A background refetch must not swap the form under a draft.
- A write and a Reload never overlap. A write's late 412 would mark as stale the
  version Reload had just installed.
- Reload reads the network, then what the dialog shows at the version it now holds.

## A network gone during Reload

A click handler cannot reach the router, so Reload records that the network is gone
and the next render throws Not found.

The file-backed warehouse keeps only the latest version. A read pinned to a version
retired since the dialog opened answers 404 with the problem type
`/problems/version-not-found`, which `isRetired` reads as stale, not as gone.

## Delete names the network as it is now

A rename landing first would make the delete a 404, which reads as already deleted.

## Names

- Two names are compared without case, which is stricter than the API. A name held in
  another spelling is then not created alongside it.
- The New project choice has the value `/new`. A project's name cannot hold `/`, so no
  project can hold that value.

## The snapshot picker

- It renders the first 50 matches only: a year of hourly labels is 8,760 options.
- Base UI clears the input to the empty selection's label as the picker closes, with
  the reason `input-clear`. The form ignores that reason. A person's own clear arrives
  as `input-change`.

## History is assumed kept until the server says otherwise

`keepsNetworkHistory` answers true while the capabilities read is pending or has
failed, as a git-backed server would.
