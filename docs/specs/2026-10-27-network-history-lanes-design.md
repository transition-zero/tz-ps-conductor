# The network page's History as one timeline with a side lane

Issue #1192. Frontend only: `frontend/src/features/networks/network-history.tsx` and
`history-lanes.ts` beside it.

## Goal

The History rail on the network page had a grey card for the current version, a box
around each run, text links for "Version history" and "Compare versions", and "Saved"
before each date. It becomes one connected timeline that also shows where a version
left the current line, the way a git graph does, without widening the rail in the
usual case of no branch.

## Decided

1. **One timeline, newest first.** The current version is the top entry, marked with a
   `current` badge. No card around it and no box around a run. A run is its status
   words, its link (`RunLink`), and a muted line with its facts and date; a succeeded
   run keeps its objective.
2. **Compare and Version history are small outline buttons beside the heading**, each a
   `Button` rendering a router `Link`. Compare opens the current version against its
   parent, under the same conditions as before: history is kept, and the current
   version and its parent are known.
3. **No "Saved".** A version shows its date, and "from vN" when its parent is not the
   next version down its own lane. The current version keeps its description and its
   lineage (`NetworkLineage`) as muted lines.
4. **At most two lanes**, drawn as an inline SVG column to the left of the entries.
5. **Unchanged:** the 8 most recent entries after the current version
   (`SHOWN_IN_HISTORY`), merged by date; stored times are whole seconds, so a tie puts
   a run first and versions by number, highest first; the loading skeleton; the read error line; the
   links on versions and runs; the capability gate on Compare.

## The lane rule

- **A version's parent is `parent_version_id`.** It is the commit the version was
  written on top of, so it is the edge of the history graph. `restored_from` names
  whose content a restore copied; the restore itself is written on top of the current
  version, so it is not an edge. A version with no parent recorded takes the nearest
  lower version number, as Compare always has.
- **Lane 0 is the current line**: the current version, its ancestors, and the runs made
  on them (`Run.network.version_id`).
- **Lane 1 is every other version among the shown entries, and the runs made on it.**
  Its entries are faded and its lines dashed. Several side branches share it.
- A line runs from each entry down to what it came from: a version to its parent, a run
  to its version. A lane-1 line that reaches a lane-0 version joins into that version's
  dot. A line whose target is listed but outside the shown window runs off the bottom.
- With no lane-1 entry shown, the column is one lane wide.
- When the current version is not in the listing, or the listing fails, every entry is
  in lane 0.
- Run dots keep `RunDot`'s status colours; a version's dot is a ring, the current
  version's solid.

## Accessibility

The lane column is `aria-hidden`. A lane-1 entry carries a visually hidden line, "On a
side branch from vN.", naming the current-line version it left from, or "On a side
branch." when that version is not listed. Compare and Version history keep their names;
as Base UI buttons rendered as links they have the `button` role and an `href`.

## Left out

- More than two lanes, and any ordering other than by date.
- Drawing a restore's `restored_from` as a second edge.
- A visible "side branch" label: the fade, the dashed line and "from vN" carry it.
- The `current` badge on storage that keeps one version, where the name already reads
  "Current version".
