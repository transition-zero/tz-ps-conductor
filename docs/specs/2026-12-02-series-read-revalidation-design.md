# Let a series read be revalidated

Issue 2941, part 2. The design of the timestep window is
`2026-12-02-timestep-window-design.md`.

## What is wrong today

The six `GET` routes that read a network's series send an `ETag` of the version id and
take no `If-None-Match`, while 14 other routes in `tz_ps_http/routes.py` do. A client that
re-reads a version it already holds runs the whole pipeline again: the warehouse stages
every selected series to parquet and DuckDB builds the body, to send bytes the client has.

Two routes answer 304 already, and both do it on the version id alone: the component
listing (`GET …/components/{type}`) and the component columns read. A PostgreSQL warehouse
gives a network created again under a name it held before the version ids of the network
before it, so a stale tag matches and the client is told its old body is current.
`tests/postgresql_expected_failures.txt` records that as a known failure of the component
listing's own scenario, under issue 1412.

## What the reader sees after this change

A client that sends back the `ETag` it was served is answered 304 with no body while
nothing that shapes that body has changed. A client that holds a tag of a network that was
deleted and created again is answered the new network.

## One revision of a version, digested by every conditional read

`_build_version_revision(record)` digests three facts about the version a read answered:

- the version id,
- `NetworkRecord.created_at`, the time the record was first written, which never moves, so
  two networks of one name are never one,
- the version's status, which moves without the version id on a backend that keeps no
  history, and which a body that answers results moves with.

Each conditional route digests that revision beside every request value its own body moves
with. For a series read that is the kind (input or output), the narrowing lists and the
window. The two routes that answer 304 today move onto the same revision, which is what
fixes issue 1412 for the component listing.

## The ETag stops being the version id

`components/headers/ETag` in the published contract describes the version id "which an
`If-Match` on a later write repeats". The six series routes, and the two routes that
answer 304 today, now describe a new `ConditionalETag` instead: a digest, not an id. A
write's precondition takes the `version_id` out of the body, which every response that
answers a version carries, because the SDK cannot read headers.

The CSV reads are each a `POST` and keep the version-id tag they have.

## What could break, and what proves it did not

- **A 304 for a body the client has not got.** `series_read_revalidation.feature`
  revalidates each of the three input reads, in the strong and the weak tag form, on both
  warehouses; then after a write, after the network is deleted and created again, and
  across two different selections and two different windows.
- **A 304 for a version that is no longer solved.** The status is in the revision, so an
  output read's tag moves when the results go.
- **The known PostgreSQL failure.** Its line leaves
  `tests/postgresql_expected_failures.txt`; the scenario now passes, and the suite fails a
  listed test that passes.
- **The cost of an unconditional read.** A read with no `If-None-Match` reads no record
  for the tag, so it is unchanged.

## What this part leaves undone

- The rest of issue 2941: every series in parquet, one staging write for every attribute
  pair, and the three notes PR #2805 left behind.
- A conditional read still stages nothing only when it answers 304. A 200 stages as
  before.
