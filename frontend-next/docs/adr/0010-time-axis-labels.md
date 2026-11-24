# 0010 Time axis labels

Status: accepted, recorded 2026-11-24 from the code as built

`src/features/networks/time-axis/timesteps.ts` and `weightingsFromSpacing` in
`src/features/networks/utils.ts`.

## A label is a wall-clock time, handled as UTC

A label has no zone. It is read and written as UTC, so a daylight-saving change in the
browser's zone cannot move it by an hour or a day.

- The date is set with `setUTCFullYear`, not `Date.UTC`, which reads a year from 0 to
  99 as 1900 to 1999.
- A fraction of a second can run past the milliseconds a `Date` holds, so two labels'
  fractions are compared as text.

## Two labels are the same when the server says so

`DATE_TIME` follows the server's `_build_timestep_key`. Its groups take any decimal
digits, as Python's `\d` does, with no calendar check. A zone is compared as written,
with `Z` and `+0000` read as `+00:00`, so `10:00+01:00` is not `09:00Z`.

## Month steps count from the start

Each label of a month or year step is the start plus a whole number of steps. Stepping
from the previous label would lose the 31st after February: 31 Jan, 28 Feb, 31 Mar.

## An end date covers its whole day

When the step's unit moves under a day, an end that was a date gains 23:59, not 00:00,
so the axis keeps that day.

## The labels file limit

`MAX_LABELS_FILE_BYTES` is 16 MiB: 100,000 rows at 160 bytes, well above any real label
row, so only a wrong file reaches it.

## Weightings from spacing follow PyPSA

`weightingsFromSpacing` does what PyPSA's `set_snapshots(weightings_from_timedelta=True)`
does: each weighting is the hours to the next snapshot, and the last repeats the one
before it.
