# Stored query answers, and the Map's means for an older version

Issue #3157. This document settles how a saved card's answer is worked out once and read
from storage, and how a version saved before #2820 gains the file the Map reads.

## Goal and scope

Two tabs of a large network work the same numbers out again on every page load.

- **The Visualisation tab.** Each card that reads numbers sends its own
  `POST …/values:query`, and the server works the formula out each time. A version never
  changes, so the answer to one request on one version never changes either.
- **The Map tab.** The Map's `components:columns` read asks for the mean of each load's
  `p_set`. Since #2820 a save writes those means to a parquet beside the version, so the
  read answers 3,000 rows instead of scanning 26 million values. A version saved before
  #2820 holds no such file, and each Map load works the means out again. On PyPSA-Eur
  `elec.nc` that measured 2.1 s of a 2.96 s read.

This work stores the answer to each saved card's own request, under the version it was
worked out on, and reads it back in `values:query`. It also gives an older version the
means file. It does not make a zoomed card, a filtered card, or a card the user opens full
height any faster.

## Words used here

- A **view** is a dashboard. In the Visualisation tab the user sees a row of tabs, and each
  tab is one view. The model is `View`, and the routes are `…/views`. A network holds up to
  12 (`MAXIMUM_VIEWS`).
- A **panel** is a card on a dashboard. The model is `Panel`. A panel that reads numbers
  holds a `PanelQuery`; a Markdown panel holds none. A view holds up to 40
  (`MAXIMUM_PANELS`).
- A **value query** is the request `POST …/values:query` takes, parsed as
  `ValueQuery` (`tz_ps_models.grouped_values`). Its answer is a `GroupedValues`.
- A **query answer** is one `GroupedValues`, stored under the version it was worked out on
  and the request that produced it. The server stores and reads numbers; it draws nothing,
  so the stored thing is named for the request and not for the chart.

A new PyPSA network starts with two views, from the framework's own
`starting_views.json` (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/`), which the server
answers and the client draws:

- "Overview", 12 panels. It reads input data, so it draws on any network.
- "Results", 17 panels. It is hidden until the network is solved.

## The decisions this document settles

### 1. A query answer is stored beside its version, and read on its own

Each backend stores it where it already stores something beside a version, which is
decision 26 of `docs/specs/2026-11-30-stored-headline-figures-design.md`:

- **git:** one ref for each version, `refs/tz-ps-warehouse/query-answers/<commit sha>`,
  holding a blob of a JSON object. Each key is a request digest and each value is one
  answer. One ref for each version, not one for each answer, so a network of 100 versions
  adds 100 refs rather than 1,200, and the refs job packs them as it packs the others.
- **the JSON warehouse:** the record's own payload, rewritten in place, as the run values
  and the figures already are.
- **PostgreSQL:** a table of its own, `version_query_answer`, keyed by the version and the
  digest.

**A query answer is read on demand, by its digest, and is not part of `record.metadata`.**
This is where this document departs from decision 26. A stored figure is a few numbers, so
folding it into the metadata every read already parses costs nothing. A query answer holds
a number for each group and, over time, for each time step, so folding it in the same way
would make every read of every version parse every answer it holds, including the reads
that draw no chart. On PostgreSQL the same reasoning keeps the answers out of the version
row's metadata column.

Rejected: one store for every backend, such as a table in the runs database. A network's
data would then live in two places, so a delete of a version would have to reach into a
second database, and a copy of the storage root alone would not carry the answers.

Rejected: a cache in memory. A restart loses every answer, and the desktop app restarts
often, so the first load after each restart would be slow again.

**A stored answer is invalidated by its key, not by a sweep.** The key holds the version
revision and the revision of the version's run values, so a measures write, which keeps the
version and its id, puts every later reader on a key the old answers are not stored under.
`update_run_values` also discards them, after it writes the values. A delete of a version
deletes its answers, which the git ref and the PostgreSQL foreign key both give.

**What is stored is a JSON codec of `GroupedValues`, under a format marker.** The stored
form belongs to the domain type, not to the HTTP response.

The response body is not an option, although it looked like the cheaper one. The route
turns a `GroupedValues` into bytes with `serialize_grouped_values`, which lives in
`tz_ps_http`. The tidy-up job runs in `tz_ps_conductor`, which sits below `tz_ps_http` in
the import layers, so the job cannot reach that serialiser, and the job produces most of
the answers. Storing the body would need the serialiser moved down, which would drag the
response schemas with it.

So `tz_ps_models` gains `serialize_grouped_values_for_storage` and
`parse_stored_grouped_values` beside `GroupedValues`, and the route serialises a stored
answer with `serialize_grouped_values` exactly as it serialises a live one. The body and
its `ETag` are then the same by construction, because one serialiser makes both.

Each stored answer carries `ANSWER_FORMAT`, an integer in `tz_ps_models` beside the codec,
and a reader ignores an answer stored under any other value. A change to `GroupedValues` or
to the codec raises it, and every stored answer is then worked out again. Because the codec
and the number sit in one package with the type they describe, the rule stays inside that
package, and a test of the codec's output against a fixed `GroupedValues` fails when the
shape moves without the number.

**Parsing a stored answer makes a Python object for each number.** That is the cost of this
shape, and it is the cost the route already pays: a results route answers JSON, so it makes
a Python object for each number by design, which `backend/CLAUDE.md` records. A stored
answer is therefore no more expensive to answer than a live one, and it skips the storage
read and the formula.

### 2. The key is the SHA-256 of the version, its run values and the normalised query

The warehouse stores an answer under one digest, which `build_answer_key`
(`tz_ps_models.query_answers`) works out as the SHA-256, in hex, of three parts: the
version revision, the revision of the version's run values, and `hash_value_query` of the
parsed `ValueQuery`. The version revision parts two networks created under one name; the
run values revision parts the values before a measures write from the values after it.

The digest covers the whole request, `page_conditions` and the time window included. So a
request under a page filter, or over a different window, has a different digest and finds
no stored answer. That is what makes the match safe: nothing has to reason about which
parts of a request change the answer.

The digest is worked out from the parsed query and not from the request's bytes, so two
clients that spell the same query differently still match.

### 3. The job answers the panels of the network's first view, on the current version alone

The job reads the network's views through `ViewWarehouse.find`, which answers them in tab
order, and takes the first one. It answers each panel of that view that holds a `query`.

**It works on the current version of each network and on no other.** The Visualisation tab
opens on the current version, so that is the load this work is about. A version the user
reaches through the history still works its answers out live, and fills the store as
decision 7 says. Answering every version of every network would multiply the work by the
length of each network's history for a load almost nobody makes.

So the work left to do is one row for each network: its current version, its first view,
and the panels of that view that hold no answer under their digest. A save makes a new
current version, so the job finds that network again on its next firing with nothing
stored.

**Nothing the job does depends on frontend behaviour.** It does not work out which tab the
browser would open, and it does not derive a window, a group limit or a chart type. The
request it answers is the panel's stored `PanelQuery`, as decision 4 extends it, and
nothing else. A view the user reorders changes which view is first, because the stored
order changed.

On a new PyPSA network that is the Overview view, so 12 panels. Going on to answer every
view is about 40 lines, and belongs with a measurement of what one panel costs.

**The cost of one panel is not measured.** The issue records 2.1 s for the Map's means and
nothing for a value query. The implementation measures one Overview panel and one Results
panel on `elec.nc`, and records both beside the numbers in the pull request.

### 4. `PanelQuery` gains the three parts the client derives

`PanelQuery` is `QueryBody` plus `component_type` and `expression`. `ValueQuery`, which the
route takes, is `QueryBody` plus `time`, `limits`, `split_by_sign` and `page_conditions`.
The client derives the first three from the panel's `display`, which the server stores
whole and never reads (`frontend/src/features/visualisation/utils.ts`, `valueQuery`):

- `limits`, from the panel's width in the grid and its facet. `GROUPS_KEPT` turns the
  column span into the group count, so the same panel asks for 25 groups at a quarter width
  and 100 at full width.
- `split_by_sign`, from the chart type. A stacked chart with the aggregate `sum` sends
  `true`.
- `time`, for a chart over time, from its resolution and its opening window.

Without them the job cannot build the request the client sends, so no request would match.
So `PanelQuery` gains `time`, `limits` and `split_by_sign`. The client writes them when it
saves a panel and sends them unchanged. The page still supplies `page_conditions` and its
own window, and those stay out of `PanelQuery`.

The server cannot derive these three itself, because each comes from `display`, and the
server reading `display` would make the server learn how the client draws a panel. That is
the rule this keeps: the backend learns what a panel reads, never how it is drawn.

Two consequences to accept:

- **A resize changes the stored query.** The width lands in `limits`, so a user who makes a
  panel wider saves a new query, and the job answers that panel again. The next load of
  that panel is slow once more.
- **A panel saved before this change is answered, and that answer is never read.** The job
  builds the request from a query with no window and no limits, and the client sends one
  with both, so the digests differ. The job does not try to tell such a panel apart. There
  is nothing it could read to do so: a metric card over no time axis legitimately sets none
  of the three, so "holds none of the three" does not mean "saved before this change". The
  cost is one wasted answer for each old panel on each version, paid out of the spare
  capacity the job runs in, and it stops once the client saves that panel again. No answer
  is wrong, and nothing is retried, because the job stores the answer under the digest it
  worked out and the next firing finds it there.

#### Two pydantic classes move down

`PanelQuery` is a pydantic model stored as JSON, so `time` and `limits` need pydantic
forms. Those exist only as `tz_ps_http.schemas.TimeWindow` and `GroupLimit`, which sit
above `tz_ps_models` in the import layers, and as frozen dataclasses of the same names in
`tz_ps_models.grouped_values`, which a stored model cannot use.

So the two pydantic classes move into `tz_ps_models.query_body` under the names they
already have, `TimeWindow` and `GroupLimit`. One definition then serves the stored panel
and the request body, so the two cannot drift apart.

They keep those names rather than taking a suffix, because the package already answers this
question. `query_body.py` defines pydantic `FilterCondition` and `ValueFilter`, and
`grouped_values.py` defines frozen dataclasses under the same two names. A caller that needs
the pydantic one reaches it through the module, as `routes.py` does with
`query_body.FilterCondition`. The two new classes follow that, and the published component
names stay as they are.

A suffix would also break `pickle`, which locates a class by its qualified name. Keeping the
published name while renaming the class needs the class to lie about its qualified name, and
a class whose qualified name names nothing in its module cannot be unpickled. DBOS pickles a
step's arguments, so that would leave a `PanelQuery` no step could carry.

### 5. An answer above a size limit is not stored

`MAX_STORED_ANSWER_NUMBERS` is 250,000. The job does not store an answer above it, and
`values:query` works that request out as it does today.

The sizes this bounds: a chart by category keeps at most 100 groups (`X_LIMIT`) over at
most 12 facets (`FACET_LIMIT`), so 1,200 numbers. A chart over time multiplies those groups
by the time steps in its window, and a window of one week of hourly data is 168 steps, so
about 200,000 numbers in the worst case. The limit therefore stores every case a saved
panel produces and refuses a window the user widened past the opening one.

A version holds at most `MAX_STORED_ANSWERS_FOR_A_VERSION` (40) answers, and the oldest
write is dropped first. The number is `MAXIMUM_PANELS`, so one view's panels never evict
each other. An answer the route stores can still evict one the job stored; eviction by
origin is a later ticket.

### 6. The work runs as a scheduled tidy-up job, paced so it uses spare capacity

The job runs on a clock, not on a write, with one exception: an import triggers both
prefill jobs once it ends, so a new network is warm before its first page load. It runs on
the scheduled-job seam, `ScheduledJobs` (`tz_ps_ports.scheduled_jobs`), which the durable
runner already drives:

- `run_scheduled_job` is a DBOS workflow. It runs one bounded part, then enqueues the next
  part as a workflow of its own. One firing runs up to `MAX_PARTS_PER_SCHEDULED_RUN` (100)
  parts, and the chain stops as soon as a part answers "nothing left to do".
- Its queue has `global_concurrency=1`, so one part runs at a time across every process.
  The job therefore never overlaps itself, and two API processes never answer one panel
  twice. Each part is a workflow of its own, so the queue frees between parts and an export
  waits for one part, not for a whole firing.
- DBOS records each finished part, so a restart in the middle of a firing does not repeat
  the part that finished. It does not catch up the firings of a downtime: `apply_schedules`
  leaves `automatic_backfill` False. A start arms each schedule about thirty seconds back,
  so a tick inside that window still fires, and an older tick does not. After a real
  downtime the job therefore does its first work at the schedule's next firing, which is
  within five minutes of a start.

**One part is one panel's answer.** A part reads the next network whose current version and
first view hold a panel with no answer, works that panel out, stores it, and answers True.
It answers False once nothing is left.

The conductor contributes two job names: `write-missing-query-answers`, and
`write-missing-series-aggregates` for decision 8. They are separate because they read
different things and fail for different reasons, and the queue runs one part at a time
whichever name it is running.

**A write to a view needs no trigger of its own.** The issue asked for one, so that a panel
the user adds or edits is answered on the current version. The job gives that already: the
edited panel has a new digest, so the next firing finds it with nothing stored. Nothing in
a write path changes.

**No `APPLICATION_VERSION` bump.** The engine gained `run_scheduled_job` at version 16.
Adding a schedule name changes no step, no step's parameters and no type a step returns.

#### The pacing

Two mechanisms together, because each covers what the other does not.

- **Low operating system priority, on a thread of the job's own.** Each part runs on a
  thread it creates, and on Linux that thread lowers its own priority to 19 before it
  starts. The scheduler then gives it CPU only when nothing else wants it, so the job
  takes the spare capacity on an idle machine and yields within milliseconds once a
  request arrives.

  **The part must not run on a pool thread.** A thread that lowers its priority cannot
  raise it again without privilege, so a pooled thread would go on serving user requests
  at the lowest priority for the rest of the process's life. The part therefore owns its
  thread, and the priority dies with it.

  **Only Linux narrows this to one thread.** Linux counts a thread as a task, so
  `os.setpriority(os.PRIO_PROCESS, 0, 19)` moves the calling thread alone. On macOS and
  the BSDs the same call moves the whole process, which would slow every request the API
  serves, so the job does not make it there. Windows has no `os.nice`. On both, the pause
  below is the pacing, and that is the desktop app's case rather than the release image's.

  Rejected: a child process, as the export and the measures backfill use. Those are routed
  through a `LocalProcess…` in `tz_ps_runner` that owns the spawn, the pipe and the cancel
  watch. A value query needs none of that: it is a warehouse read, not a solve. Adding one
  would be about 200 lines of process plumbing to buy the same pacing a thread gives.
- **A pause the firing takes by ending early, not by sleeping.** One firing works for
  `compute.tidy_up_seconds` divided by one plus `compute.tidy_up_pause_multiple`. At the
  default of 1.0 the job works for half of the window, so it never takes more than half of
  one core, whatever the priority does. This bounds the memory and disk pressure that
  priority does not touch. The part never sleeps: the scheduled jobs' queue runs one part
  at a time and the exports share that queue, so a part that slept would make an export
  wait for the sleeping as well as for the work.
- **Every read goes through the one `ReadBudget` the requests use.** The part reserves
  `PlannedValues.reservation_bytes` on the calling thread
  (`ReadBudget.run_read_in_this_thread`), so the job and the requests together can never
  hold more than `storage.read_memory_budget_bytes`. The job is refused rather than made to
  wait, because it holds the queue's one slot, and the firing then ends.

Rejected: reading the load average. `os.getloadavg()` reports the host's load, because
Linux does not namespace it. The release image runs in a container, so the job would stall
on a busy host while its own container sat idle, and run flat out on a busy container.

**A firing is bounded in time, not only in parts.** At two seconds a panel and a two second
pause, 100 parts is about 400 seconds, which is longer than a sensible schedule, and
firings would queue behind each other during a backfill. So the part-runner answers False
once the firing has worked its share of `compute.tidy_up_seconds` (default 120.0), and the
next firing carries on where it stopped.

The schedule is `0 */5 * * * *`, every fifth minute, as the index repair job already uses.

#### Where the job lives

`ScheduledJobs` is implemented by the storage backend today, and its jobs are storage
housekeeping: git packs its refs, repairs its index and collects garbage, and PostgreSQL
sweeps deleted networks. Working a value query out is not storage housekeeping. It needs
the views, the formula engine and a child process.

So the conductor contributes a `ScheduledJobs` of its own, and the composition root joins it
to the warehouse's behind one `ScheduledJobs` that `DurableRuntime` takes. A name neither
side claims still raises `UnknownScheduledJobError`, so the engine's existing warning for a
stale schedule stays correct.

### 7. `values:query` answers from a stored answer, and stores what it works out

The route works the digest out from the parsed query and asks the warehouse for an answer
under the version and that digest. With one it serialises that answer and reads nothing
else. Without one it works the answer out as it does today, and writes it under the digest
when it is within the size limit.

So the first load of a panel the job has not reached is as fast as today and fills the
store, and the second load reads it. A version the user reaches through the history is
therefore fast on its second load too, which is why the route writes as well as reads.

**A request for the current version matches.** The route resolves `version=` to a concrete
version id before it asks the store, which `read_value_plan` already does through
`get_document`. So a request that names no version and a request that names that version's
id find the same stored answer.

The `ETag` is set from the version id the route resolved, which is what
`_set_etag(written, grouped.version_id)` does today, so a stored answer and a live answer
carry the same `ETag`.

### 8. The filling job gives an older version its means file

The means file is `series-aggregates.parquet` in the version's own commit tree
(`AGGREGATES_FILE`). `write_stored_aggregates` writes it where the partitions are written,
so a save that writes new partitions writes new means, and a save that keeps its parent's
partitions carries the parent's file by its blob sha.

A commit cannot gain a file, so a version saved before #2820 needs decision 1's shape
again: a ref for each version, `refs/tz-ps-warehouse/aggregates/<commit sha>`, holding the
parquet as a blob. `find_aggregates` and `find_aggregates_sha` look in the commit tree
first and at the ref second, so no reader learns a second place to look. They have two
callers, `GitJsonNetworkWarehouse` and `_read_catalogs`, and both keep their one call.

The second job name of decision 6, `write-missing-series-aggregates`, writes it. One part is
one version: it extracts that version's partitions into a scratch directory, runs
`write_stored_aggregates` over them, and writes the blob and the ref.

It runs on the job's own thread, as the answers part does, and under the warehouse's
DuckDB memory cap rather than the solve's. Grouping every value of a version can outgrow
that cap, and `write_stored_aggregates` is best effort by contract: it logs, discards what
the statement left behind, and answers False. So a version too large for the cap is
recorded as tried and the job moves on, which is the behaviour decision 8 already needs.
No child process is required for that, only the contract the writer already keeps.

This part works on the current version of each network, for the same reason decision 3
gives: the Map opens on the current version.

A version whose partitions the statement cannot group keeps no file, and the part answers
True so the job moves on. The ref's absence is then the record that it was tried, which is
not enough on its own: the next firing would try it again. So a part that fails writes the
ref holding an empty parquet, which means "tried, and not worked out", and the read treats
an empty file as no file. That matches decision 27 of the stored figures design, where a
null value under the current hash says the same thing.

PostgreSQL stores no means at all, not even on a current version, so this part changes
nothing there. Its Map read needs measuring before anyone designs one.

## Changes by package

### `tz_ps_models`

- `PanelQuery` gains `time`, `limits` and `split_by_sign`, matching `ValueQuery`'s types.
- The pydantic `TimeWindow` and `GroupLimit` move into `query_body.py` from
  `tz_ps_http.schemas`, which then imports them from there.
- `hash_value_query(query)` beside `ValueQuery`, and `MAX_STORED_ANSWER_NUMBERS`.
- `build_value_query(panel_query)`, which makes the `ValueQuery` a stored panel asks for.
  `component_type` is dropped, because a value query reads its types from the formula.
- `serialize_grouped_values_for_storage(grouped)` and `parse_stored_grouped_values(held)`,
  the stored form of an answer, beside `GroupedValues`.
- `ANSWER_FORMAT`, which every write and read compares, with the rule in its docstring.

### `tz_ps_datawarehouse`

- `NetworkWarehouse.write_query_answers(key, answers, *, version_id)` and
  `find_query_answer(key, digest, *, version_id)`, with the async and sync wrappers and the
  threaded wrapper, as `write_figures` already has them.
- git: the `query-answers` ref prefix and its read, write and delete, beside the figures
  ref; the `aggregates` ref prefix, and the second lookup inside `find_aggregates_sha`.
- the JSON warehouse: the answers in the record's payload, rewritten in place.
- PostgreSQL: the `version_query_answer` table, one Alembic revision, and the delete through
  the version's foreign key.
- The warehouse contract suite gains the answers, so every backend proves the same
  behaviour.

### `tz_ps_conductor`

- `tidy_up_jobs.py`: the tidy-up job's `ScheduledJobs`, its two kinds of part, the
  pacing, and the time budget.
- `dependencies.py`: joins the conductor's scheduled jobs to the warehouse's.
- `compute_config.py`: `tidy_up_pause_multiple` and `tidy_up_seconds`.
- `project.py`: the stored-answer read and write around `read_planned_values`.

### `tz_ps_http`

- `values:query` asks for a stored answer first, and stores what it works out.
- No new route, and no new field on `ValueQuery`.

### `contracts/openapi`

- `PanelQuery` gains the three properties. Each is optional, so a client that sends none
  still writes a valid view.

### `frontend`

- `valueQuery` writes `time`, `limits` and `split_by_sign` into the panel it saves, and
  sends them unchanged.

## Test plan

- The warehouse contract suite stores an answer, reads it back, and proves a delete of the
  version removes it, on git, JSON and PostgreSQL.
- A unit test proves `hash_value_query` gives one digest for two spellings of one query,
  and different digests for two queries that differ only in `page_conditions`, only in the
  window, and only in a group limit.
- An acceptance scenario saves a view, runs the tidy-up job to its end, and proves the next
  `values:query` for each panel of the first view answers the same numbers as a run with
  the store empty. This is the test that matters: the stored answer and the live answer must
  agree for every preset view.
- A scenario proves a request with page conditions, and one over another window, answer as
  they did before this change.
- A test proves the job answers a metric card that sets no window and no limits, so the
  three parts being absent never stops a panel being answered.
- A test proves an answer above `MAX_STORED_ANSWER_NUMBERS` is not stored and is still
  answered.
- A test proves an answer stored under another `ANSWER_FORMAT` is ignored and worked out
  again, and a second test fails when the stored shape of a fixed `GroupedValues` moves
  without `ANSWER_FORMAT` moving.
- A round-trip test proves `parse_stored_grouped_values` of
  `serialize_grouped_values_for_storage` gives back the same `GroupedValues`, with a
  non-finite number, a gap read as None, a negative series and two columns among its cases.
- A test proves a part answers False once the firing has spent its time budget.
- A test proves the job answers the current version and leaves an older version alone.
- A git test proves `find_aggregates` reads the ref for a version whose commit tree holds no
  file, and prefers the tree's file where both exist.
- A measurement, recorded in the pull request: the time of each `values:query` of the
  Overview view of `elec.nc` before and after, and the `components:columns` time before and
  after the means file exists.

## Size

Not measured. Estimates:

- `PanelQuery`'s three fields, the two pydantic classes moving down, the contract, the
  digest, the stored codec, and the frontend writing and sending them: about 350 to 450
  lines.
- The answer store across the three backends, with the contract suite: about 450 to 650
  lines.
- The tidy-up job, its pacing and the composition root's join: about 250 to 350 lines.
- The means ref and the filling part: about 200 lines.
- Tests: about 400 to 600 lines.

## What this leaves to later

- A zoomed panel, a panel under a page filter, and a panel the user opens full height each
  work their answer out on the first view and read the stored answer after that.
- Only the first view is answered ahead of time. Every view, or a budget across views, waits
  on the measurement of what one panel costs. About 40 lines for every view.
- PostgreSQL stores no Map means. Measure its `components:columns` read before designing
  one.
- The Map still waits for the load means. A second request after the Map draws would remove
  that wait on every backend. About 50 to 100 lines, frontend only.
- The optimisation that proves an answer cannot have moved, so a write can carry its
  parent's answer over, is not taken. A version's answers start empty.
