# Changing a network's series with a JSON body

Date: 2026-09-23
Issue: [#153](https://github.com/transition-zero/tz-ps-composer/issues/153)

## 1. The problem

A solve reads each input series from a parquet object in the object store, so no input
number becomes a Python float on the way into a solve. The write side had no such route.
A large series could only enter the warehouse as a `NetworkModel` in Python memory, and
no HTTP route accepted one at all: the only route that took values was `create_component`,
whose body is JSON.

A year of hourly values for twenty generators is about 175,000 numbers, and one Python
float per number costs about 5.6 MB. A real model is larger again.

## 2. Scope

A person changes the values of one or more series for one stored network. The bytes go
into an object store object as they arrive, the server stages them to parquet, and the
warehouse then writes a new version
of the network holding those series.

Out of scope: uploading a whole model file (#152), and any change to the solve path.

## 3. The body format

The request body is JSON, in the shape `GET .../results` already answers `outputs` with:
url token, then attribute, then component name, then the series.

```json
{
  "generators": {
    "p_max_pu":      {"gas": [0.82, 0.79, 0.91]},
    "marginal_cost": {"gas": null}
  }
}
```

JSON and not parquet. A browser cannot make parquet without a library, and OpenAPI can
describe a parquet body only as `type: string, format: binary`, so the generated frontend
client would get no types at all. The nested map is already published on the read side, so
orval types it today, and a client round-trips results into inputs with one data structure.

The numbers still reach storage as parquet. `Project.write_series` stages them there, and
DuckDB does the reading, so no number of the body becomes a Python float.

**An empty array or `null` removes that series.** An omitted key is a carry-forward, so a
client that changes one series sends one series. Nothing else removes one.

## 4. The route

`PATCH /projects/{project}/networks/{name}/series`, with media type `application/json`. It:

1. Refuses a body in another media type with 415 `unsupported-media-type`. The body is
   bytes rather than a model, so FastAPI matches no media type for it.
2. Streams the body as bytes and never parses it.
3. Calls `Project.write_series` with those bytes and the request's correlation id. The
   project segment resolves `_unassigned` the way every other route does.

It answers 200 and a `NetworkVersion` body: the version the change wrote.

`PATCH` and not `PUT`, because a series the body does not name is carried forward. #272
defines `PUT` on a network as a replace, and one verb must not mean both.

**The route names no parquet.** `Project.write_series` owns the staging, because it is
the layer that can reach both the component type spellings and DuckDB.
`tz_ps_http` would need DuckDB in its wheel to do it, and the warehouse must never see a
url token.

**The project factory holds the staging space.** A `SeriesStagingSpace` is the object store
and the DuckDB limits that a change is staged with. `Project.build_factory(warehouse,
staging_space)` takes one, and the route gets both from FastAPI dependencies. So
`write_series` reads no config, and a caller with its own warehouse also stages in its own
store.

**`write_series` takes a stream of bytes or a mapping already in memory.** A stream keeps
every number out of Python; a `SeriesPatch` mapping cannot, because its numbers are Python
floats before the call. The route streams the body from the socket: the worker thread
awaits each chunk of `request.stream()` on the event loop, so Python never holds the body
whole.

**The body is staged a series at a time, within DuckDB's memory limit** (#1334). Parsed
whole, as one JSON value cast to nested maps, a body needed about 230 bytes of DuckDB
memory for each value, so 9.8 million values failed at the default 1 GiB
(`StorageConfig.duckdb_memory_limit_bytes`). `series_patch_lines` reads the body in the
chunks it arrives in and writes one line of JSON for each series, the values copied as the
body spelled them. The lines go to a scratch file under DuckDB's temp directory in batches
of 8 MiB, and DuckDB inserts each batch into one table of the change's series. A series of
numbers alone is read straight into `DOUBLE[]`, and one of numbers and the strings `"NaN"`,
`"Infinity"` and `"-Infinity"` is cast to it from the list's text; any other keeps the
value-by-value checks. An item route's `{"values": [...]}` becomes one line of the same form
and takes the same path. A leading UTF-8 byte order mark is skipped. A series DuckDB cannot
read is named in the refusal, with DuckDB's own reason.

## 5. The key space

One change stages `upload/<staging_id>/series.parquet`, and never anything under
`handover/<job_id>`:
`discard_orphan_handovers` deletes each key under that prefix whose job is gone, and a
change names no job.

**The object does not outlive the call that made it.** `Project.write_series` discards it
in a `finally`, so a body
that arrived whole, a warehouse that refused it and a client that went away all leave the
store as they found it. There is no sweep, because there is nothing for a sweep to find:
only a process killed mid-upload leaves an object behind, and the key names the correlation
id of the request that died, which is the id in that request's log line.

`tz_ps_composer` owns `STAGING_KEY_PREFIX`, which is `upload`, as `tz_ps_runner` owns
`handover`. Nobody configures either.

## 6. The warehouse

`NetworkWarehouse.update` takes its content as one of four forms:
`content: NetworkModel | SolveResult | SeriesChange | None`. Each form carries its own
facts, so the signature cannot express a wrong combination:

- `SolveResult(authored_by, handover)` is a run's version. `handover` is None for a solve
  that produced no results.
- `SeriesChange(series_to_write, removed_series)` is a person's version: one parquet
  object of series to write, and the series to remove.

The version a `SeriesChange` writes is:

- the parent document with its results dropped, as `document_without_results` gives;
- plus one parameter for each series the parquet holds, which
  `build_version_with_incoming_series` appends;
- less each removed series, which `build_version_without_removed_series` drops;
- with the parent's timesteps unchanged.

The numbers go parquet to parquet. A series the change does not name is carried from the
parent version's parquet by `SeriesToCopy[StoredSeries]`, so a change replaces what it
names and nothing else. The git adapter's JSON mirror applies the same removals.

**A change is an edit, so it drops the last solve.** The status reads `not_run` again and
the metadata that solve wrote is cleared, which is what every other edit does. A version
holding results for inputs it no longer has is the state this rule exists to prevent.

`update` is called with `parent_version_id` left at `VersionId.LATEST`, so a change
attaches to the current version. On a versioned backend a second writer moving the network
on first is `VersionConflictError`, which the transport already maps to 409
`version-conflict`.

## 7. The checks

The warehouse refuses an upload as a whole when any of its series:

- names a component the network has not got;
- names an attribute the framework does not let carry a series, which includes an
  attribute a solve writes;
- holds a count of values that is not the count of the network's timesteps;
- indexes those timesteps as anything other than 0 to n-1.

A removal that names a component the network has not got is refused too.

The staging refuses three more things, each located on its series:

- a url token the framework does not declare, located as
  `<url_token>.<component_name>.<attribute>`, because no component type answers it;
- a series the body names twice;
- a series that holds `null` in place of a number.

DuckDB keeps both entries of a repeated JSON key, so a series named twice can arrive as a
write and a removal together. The warehouse also refuses a `SeriesChange` that writes and
removes one series, so a caller that builds a change by hand meets the same rule.

A body that is not a JSON object of the series shape, or that names no series to write or
remove, is refused while it is staged. The error is `MalformedSeriesChangeError`, which the
transport answers with 422 `malformed-series-change`. An empty change must not write a
version, because a version drops the results of the last solve.

Every refused series is reported, not only the first, so a client fixes a change in one
round trip. The refusal is `SeriesChangeRefusedError`, carrying one `RefusedSeries` per
series, and the transport answers 422 `invalid-uploaded-series` whose `errors` member
names each one as `<component_type>.<component_name>.<attribute>`, the
`SeriesIdentity.identifier`. The problem detail
carries the count and the network, not the list: an upload naming a few thousand absent
components must not put a few thousand sentences on the wire.

**A solve's handover is filtered where a change is refused.**
`build_version_with_incoming_series` drops
a solved series naming a component the network no longer holds, because the solve still
produced results and an edit during the solve is ordinary. A person who names a component
that is not there has sent the wrong file, and writing part of it would leave them
guessing which part landed.

**What "cannot carry a series" means is asked of the framework's `ParameterType`.**
`tz_ps_models.is_writable_outside_a_solve` answers False for an attribute declared
`SeriesSupport.NONE` and for one declared `is_output_field`. It answers True where the
framework declares nothing: a multi-port component grows an attribute per network
instance, so `efficiency2` is capable exactly when `efficiency` is and no declaration
reaches it. The same answer covers a framework this deployment does not register, which
declares nothing at all. This is the rule `NetworkModel.validate_values` already follows,
which is why it is written once.

## 8. What a partial upload means

An upload that names three of a network's ten series leaves the other seven as they are.
The route is `PATCH` on the network's series, a merge, which the OpenAPI
description says in as many words. Replacing the whole set instead would make a client
that wants to change one series send every number the network holds.

## 9. The types

**`StoredObject` (`tz_ps_ports`) is one object in the object store.** It holds one
`ObjectStore` and one `ObjectKey` and gives out neither. A `NetworkHandover` holds two of
them, its topology and its series, and delegates to them. An item's staged JSON and a
change's staged parquet are one each.

**`StoredObjectFileSystem` (`tz_ps_duckdb_filesystem`) serves a series object and an
optional topology object** at fixed URLs. With no topology object its topology path reads
as an absence. `build_for_handover` binds both objects of a handover.

**`ParquetSeriesReader` (`tz_ps_datawarehouse`) reads the series in one parquet object,**
whichever of a solve or a change supplied it.

**`ValidatedSeriesReader` (`tz_ps_datawarehouse`) is a change's parquet with its series
already read and validated** against the document they are written onto.
`build_version_with_incoming_series` asks its reader for the lengths and tags the
document from that answer, so the merge has to see exactly what was validated, and reading
them twice would run the query twice.

## 10. A network's time axis over HTTP

`POST /projects/{project}/networks` takes `timesteps`, a list of distinct labels, and
`GET /projects/{project}/networks/{name}` reports them. Without this no network created
over HTTP has a time axis, so every upload of a non-empty series fails the length check
and no series can be written over HTTP at all.

A network listing leaves `timesteps` empty, because it reads records rather than a
version's own document — the fidelity `metadata` already has there.

## 11. The memory bound

`tests/test_series_patch_memory.py` writes 8,760 hourly values for each of 2 generators and
then for each of 100, and reads the peak of `tracemalloc` for each. `tracemalloc` counts
Python's own allocator and not a NumPy buffer, so it measures the one thing this work
exists to avoid: one Python object per number.

The test asserts that the peak grows by less than 2 MB between the two bodies. One Python
float for each number the larger body adds would cost about 28 MB. The test does not
assert a fixed bound, because DuckDB's JSON reader takes a fixed read buffer of about
33 MB through the fsspec bridge whatever the body holds. A warm-up change runs before the
measured ones: the first write through this path imports DuckDB's and fsspec's Python
layers, about 30 MB a server pays once per process.

## 12. Still to do

**A series is read back through a solve and not through a read of its own.** A component
body never carries a series — `serialize_write_body` leaves one out, because a series
travels in the network-level parameters list — and no route reports that list. A client
that uploads a series can see it took effect only by solving. A read for the input series
of a network is its own piece of work: it needs a wire shape for a series and, to keep the
promise this work makes on the write side, a streamed body rather than JSON.

**An attribute the framework does not declare is accepted.** Section 7 gives the reason: a
multi-port attribute is undeclared and real. The cost is that a misspelt attribute is
stored rather than refused. Refusing one needs the registry to carry the port-expansion
rule for inputs the way `expanded_output_pattern` carries it for outputs, which is a change
to the registry projection and to both generated artefacts.
