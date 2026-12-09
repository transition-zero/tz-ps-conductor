# tz_ps_http

Rules that only a change inside this package can break. `backend/CLAUDE.md` holds the
error and HTTP resource rules other packages, or the contract, can break.

- **Error responses are RFC 9457 problem documents.** `Problem` in `problems.py` builds
  every one, and `PROBLEM_BY_ERROR` is where an exception type earns a status code. **Register
  specific types there, never `ValueError` itself:** `ConductorError`, `ModelsError` and
  pydantic's `ValidationError` all descend from it. A per-field failure goes in the
  `errors` extension member, one `LocatedError` each.
- **A route documents its errors with `build_problem_responses(...)`.** Do not inline
  `Error.model_json_schema()`: its `#/$defs/...` references resolve nowhere in an OpenAPI
  document.
- **A route holds no business logic.** It reads the request, names what it wants in the
  conductor's own words, and turns the answer into a response. It does not apply an edit,
  check a network, or decide how much of one to read: a component write names
  `ComponentEdit`s and calls `Project.update_components_from_edits`. What stays here is the
  transport's own policy: the `If-Match` ordering, which refusal answers 412 against 422,
  the problem pointers into the request, and the headers. **Two writes take the pair
  `build_components_change_from_edits` and `update_components` instead**, because each names
  its version from what the edits did: the multipart form writes series in the same version,
  and a cascade delete titles the version with the count of dependents the change removed.
  Neither applies an edit of its own.
- **An edit route that still reads a network reads it with
  `Project.get_network_without_series_values`, never `get_network`,** so it loads no series
  value and its save writes only what it changed. Each series there is a stand-in of its
  length that holds no value of the series, so a route must not read a series value from
  it. `component_writes_without_series.feature` fails a route that loads the whole
  network.
