# Send usage events for MCP tool calls to Userpilot from the server

The design of issue #3504.

## Goal and scope

**Goal.** A product manager can read which MCP tools a user calls, and which tools refuse
the call, beside the web UI's own numbers.

**In scope:**

- Two events, which the server sends to Userpilot's ingest: `mcp_session_started` and
  `mcp_tool_called`.
- A strict, allowlisted payload. No tool argument, no tool result and no text of an
  exception leaves the process.
- A bounded queue and one background worker, so a tool call never waits for Userpilot.
- A sending window of 600 requests a minute, which is Userpilot's limit for one token.
- One config switch, one endpoint value and one app token from the environment, with the
  installation's own id in a file beside the data.

**Out of scope:**

- Any event that names a project, a network or a version.
- Any number a reader can read for one user, or join to a web UI session.
- The frontend's own event list (`frontend/src/features/product-tips/events.ts`).
- The desktop app's consent text.

## What the server sends

The server sends the way the page sends, with the app token the page carries. **The Track
API is not available to it.** That API takes a write or admin key, it answers 401 to an app
token, and a desktop release can carry no write key, because anybody can read the files of
an installed app.

Userpilot's browser SDK speaks Phoenix channels. The server speaks the same protocol over
Phoenix's plain-HTTP transport, so no dependency carries a WebSocket. One event is three
requests:

1. `GET {mcp.usage_endpoint}/v1/lookups/{APP_TOKEN}` answers
   `{"endpoint": "wss://<host>/v0/events/websocket"}`. The host names the account's own
   region, so no setting chooses between Userpilot's regions.
2. `GET https://<host>/v1/events/longpoll?vsn=2.0.0&token={APP_TOKEN}&sdk_version=1.9.0`
   answers `{"status": 410, "token": "<session>"}`.
3. `POST https://<host>/v1/events/longpoll?vsn=2.0.0&token=<session>` carries each message
   as `[join_ref, ref, topic, event, payload]`, and answers `{"status": 200}`.

The messages are a `phx_join` of the topic `events:*`, then one `events:user` of `act`
`identify`, then one of `act` `track`, whose `events` hold `{"title", "meta"}` with the
metadata as a JSON string.

**Userpilot publishes no contract for any of this.** The frames were read from the SDK
running in a browser, with `WebSocket.send` recorded, against the token of the installed
desktop app. Four findings of that capture are load-bearing:

- **Every `events:user` message must carry `properties.auto`.** Without it the ingest closes
  the channel with `phx_error` rather than answering an error, so the send looks like a
  transport fault.
- **Every identify must carry `autoParameters.browser`.** Without it the ingest closes the
  channel the same way, so no user is made and every event of that session is lost. The
  server sends its own name there, as the page sends the browser's.
- **The edge answers 403 to urllib's own user agent.** The client names itself instead.
- **The identify makes the server's own user hold.** Userpilot accepts an event only for a
  user it has, so nobody has to create that user by hand.

**A push is answered on a later read, not by its own POST.** The POST that carries a frame
answers `{"status": 200}` whether the ingest accepts the frame or closes the channel: the
channel's own `phx_reply` waits on a read. **So the channel reads the answers once, after
the three pushes.** One read answers all three, and a refusal raises, so a refused event is
logged and counted rather than taken for a sent one. The read costs the fifth request of an
event, which is why the window admits about 120 events a minute and not 150.

**The read catches a refusal the ingest has already queued, not every refusal.** Phoenix
answers the POST that carries a push before the channel handles that push, so a refusal the
ingest is slow to queue can arrive after the read. Every send measured against the staging
ingest answered all three frames in the first read. A read that waits for the answer of each
push would cost more requests for each event, and this change does not add one.

Two rules keep that read from dropping an event Userpilot took. A read that fails, which a
long poll held open past the timeout does, is no refusal. An answer of a shape this does not
know is no refusal either. Only a refusal the reader recognises raises.

The cost of an unpublished protocol is that a change at Userpilot stops the events with no
failing test here, and the sender logs a class name alone. The answer read turns that
silence into a warning in the log, which an operator can see. A live check
against the staging environment is what would catch it before a user does, and this change
does not add one.

### `mcp_session_started`

| Field | Values |
| --- | --- |
| `client` | `claude`, `cursor`, `vscode`, `other` |

### `mcp_tool_called`

| Field | Values |
| --- | --- |
| `tool` | one of the registered tool names |
| `client` | `claude`, `cursor`, `vscode`, `other` |
| `succeeded` | `true` or `false` |
| `error_kind` | `none`, `not_found`, `stale_version`, `refused`, `too_large`, `too_slow`, `unexpected` |
| `milliseconds` | an integer from 0 to 600,000 |
| `size` | `under_1k`, `under_10k`, `under_100k`, `over_100k` |

## The open question: what one session event counts

The issue asks what one `mcp_session_started` counts, because the MCP app is built with
`stateless_http=True`.

A probe of the installed SDK answers it. The stateless path in
`mcp/server/streamable_http_manager.py` builds a new transport and a new `Connection` for
each HTTP request, with `Connection.from_envelope(protocol_version_hint, None, None)`. The
two `None` arguments are the client's info and the client's capabilities. So:

- The server handles one `initialize` request for each client connection, in a POST of its
  own. **One `mcp_session_started` therefore counts one answered `initialize` request.** A
  dashboard reads the number as answered handshakes, not as people and not as connections
  the server can tell apart: the stateless transport holds no identity, so a client that
  sends `initialize` twice counts twice.
- `ctx.session.client_params` is `None` on every other request, a tool call included. A
  probe over the stateless app confirmed it: `client_params` was `None` while the client
  had sent `clientInfo` in its `initialize`.

**Decision 1. A tool call reads the client's name from `client_params` where the transport
carries it, and from the HTTP `User-Agent` header where it does not.** The declared name is
the client's own statement of what it is, so it wins over a header any library may set. The
in-process client and the standard input transport carry `client_params`; the stateless HTTP
transport carries the header alone.

**The `tz-ps-conductor mcp` bridge names its client in that header.** A client such as
Claude Desktop starts the bridge as a command, and the bridge relays each message to the
HTTP server, so without this every tool call from it would read `other` while its session
read `claude`. The bridge reads the name from the `initialize` it relays and puts it in its
own `User-Agent`, cut to printable characters because the client chose it. Both forms are matched against fixed markers, so the value that leaves the
process is always one of the four closed values.

A client on the 2026-07-28 protocol sends no `initialize` at all, so it sends no
`mcp_session_started`. Its tool calls still carry its name. **What this leaves undone**
records the gap.

## The seams

Only a request starts a session. A notification of the same method carries no request id
and no handshake follows it, so the middleware counts it as nothing.

**Decision 2. The tool event is recorded in `RefusalServer.call_tool`
(`mcp/tool_support.py`), and the session event in a `ServerMiddleware` on
`MCPServer.middleware`.**

The issue names `RefusalServer.call_tool` as the one seam. It is the right place for the
tool event, and for one reason the middleware cannot replace: the error kind comes from the
class of the exception, and the exception is still live there. One tier higher, the SDK has
already turned the exception into a `CallToolResult` whose only trace of the cause is its
text, and the payload must never carry that text.

`initialize` never reaches `call_tool`, so the session event needs a second seam.
`MCPServer.middleware` is the SDK's own interception point, it wraps every inbound request,
`initialize` included, and the SDK already holds its own `OpenTelemetryMiddleware` there.
The middleware reads the client's name from the raw `clientInfo` of the request.

The override in `RefusalServer.call_tool` keeps what it does today, which is to rewrite a
pydantic refusal into a sentence a client can read.

**Decision 3. One class, `UsageRecorder`, owns both events.** Each seam is three lines that
call it. The recorder holds the allowlist of tool names, the error-kind map, the buckets
and the sender.

## The payload is allowlisted

The frontend's `events.ts` and `track.ts` are the model.

- Each event is a strict typed model: `model_config = ConfigDict(extra="forbid",
  frozen=True)`.
- Every field is a `StrEnum` member, a `bool` or a bounded integer.
- The metadata is flat. There is no nested object, no array and no null.
- A successful call sends `error_kind` `none`, not a null.

**Decision 4. The `tool` field is a `StrEnum` built from the registered tools, so the
model is built with `pydantic.create_model`.** `MCPServer.list_tools()` is a coroutine, so
`RefusalServer` cannot read it while it builds. It overrides `add_tool` and collects each
name as the tool is registered, and `build_mcp_server` hands `server.tool_names` to the
recorder. `server.py` already builds a `StrEnum` this way
for the framework names. A `tools/call` for a name the registry does not hold sends no
event: the name is the caller's string until the registry confirms it.

### The error kinds

The source is the `_REFUSALS` tuple in `tool_support.py` and the `McpError` subclasses in
`mcp/errors.py`. The map is read in order, so the first row that matches wins.

| Kind | Classes |
| --- | --- |
| `not_found` | `ProjectNotFoundError`, `NetworkNotFoundError`, `VersionNotFoundError`, `ComponentNotFoundError`, `SeriesNotFoundError`, `SeriesFileComponentNotFoundError`, `ImportNotFoundError`, `ExportNotFoundError`, `RunNotFoundError`, `ConstraintNotFoundError`, `ConstraintRowsNotFoundError`, `ConstraintToRemoveNotFoundError`, `LogAttemptNotFoundError`, `FileNotFoundError` |
| `stale_version` | `StaleVersionError`, `VersionConflictError` |
| `too_large` | `ResponseTooLargeError`, `TooManyValuesError`, `TooManyConstraintRowsError`, `NoRoomForLogError` |
| `too_slow` | `StorageTooSlowError` |
| `refused` | every other class of `_REFUSALS` |
| `unexpected` | a failure that is no `ToolError`, and an `UnexpectedToolError` |

A `ToolError` carries its cause, because every refusal is raised with `raise ToolError(...)
from failure`. The SDK wraps a tool's own `ToolError` in another one, so the recorder walks
the whole cause chain, to a depth of eight, and takes the first row that matches. A
`ToolError` whose chain matches no row sends `refused`, because a `ToolError` is a refusal
the server chose.

An elicitation sends no event. `RefusalServer.call_tool` answers an `InputRequiredResult`
there, and the client's answer calls the tool again, which records its own event. One
elicitation would otherwise count two calls.

A refusal carries a size too. The SDK answers a raised `ToolError` as the text of its
message, so the bucket measures the length of that message, and only the length is
recorded.

A fault inside the recorder logs a fixed sentence and the type name of the fault. It logs
neither the tool name, which is the caller's own string until the registry confirms it, nor
a traceback: a traceback raised while a refusal is handled holds that refusal's text, and
the conductor's log exporter sends a log record on.

### The size buckets

The exact count of a small answer can say how many components a network holds, so the
answer's size goes in a bucket. The size is the length in bytes of the text blocks of the
`CallToolResult`, which is the text a client reads.

## Sending adds no latency

`update_check.py` is the precedent. The sender puts each event on a bounded queue of 1,000,
and one daemon worker posts it.

- A full queue drops the oldest event. The call never blocks.
- The worker holds a sending window of at most 600 requests in any 60 seconds, which is
  Userpilot's own limit, and drops an event the window refuses. One event costs five
  requests, so the window admits 119 events a minute: it holds one event's worth of the
  limit back, because it counts an event when the event starts. The first event of a process
  also resolves the address, and the requests of an event that starts near the end of one
  window fall in the next. A bucket of tokens that starts full admits almost twice the limit
  inside the first minute.
- The worker counts the dropped events and logs that count once a minute at most. It
  counts a failed send the same way: the first one is logged at once, and one a minute after
  it, so a desktop app that is offline writes no line for each tool call.
- **An answer is read to 64 KiB.** The lookup names the host that every later request goes
  to, so a host that answers without end would otherwise fill the process. A longer answer
  is refused whole, so no prefix of one is read as an answer. The request timeout covers
  each read of the socket and not the whole body, so a host that answers slowly still holds
  the worker; nothing here bounds that.
- A failed request logs the type name of the failure and nothing else. It never logs the
  payload, nor the text of the failure: the app token travels in the address, and a refused
  address puts that address in the text of the error it raises.
- **No redirect carries the request.** The app token travels in the address, so urllib's own
  handler would hand it to whatever host a redirect names, and would turn the POST into a
  GET. The opener refuses a redirect instead.
- **A stop drops what is still queued, and waits only for the request in flight.** The worker
  checks the stopped state again just before it sends, so an event the stop overtook is
  dropped rather than sent. **The channel reads the same stop between two frames of an
  event it has begun**, so the worker has one request left to finish and never the five an
  event costs. The join is 4 seconds, longer than the 3 the request may take.
  urllib's timeout does not cover the name lookup, so one request already begun can still
  outlive the stop; nothing here bounds that, and a transport with a deadline of its own
  would.
- The worker posts with `urllib.request`, as `update_check.py` does, so the change adds no
  runtime dependency.

**Decision 5. The sender is built by `build_mcp_settings`, and started and stopped by
`McpApp.run()`.**
`build_mcp_settings` is MCP's composition root, and it already reads `McpConfig`.
`McpApp.run()` is what the host app's lifespan and the own-port listener both enter, so one
stop covers both. Building the sender starts no thread, so a test or a tool that builds the
app without running it holds no worker. The stop puts its sentinel on the queue with room
made for it, because a blocking put on a full queue would wait for a request that may never
answer, and the server's shutdown would wait with it. The sender is not a dependency of
`dependencies.py`, because `tz_ps_conductor` cannot import `tz_ps_http`.

## Configuration

**Decision 6. The switch and the endpoint are config keys of the `mcp` section. The app
token comes from the environment alone.**

| Key | Default | Meaning |
| --- | --- | --- |
| `mcp.usage_events` | `false` | True sends the events. |
| `mcp.usage_endpoint` | `https://find.userpilot.io` | The host that resolves the ingest. |

`TZ_PS_CONDUCTOR_USAGE_EVENTS` replaces `mcp.usage_events`, in the shape of
`UpdatesConfig.check_releases`, so a launcher can switch it without editing the document.
The server reads the word itself, and takes `1`, `true`, `yes` and `on` for true and `0`,
`false`, `no` and `off` for false. **A word it cannot read is dropped with one warning, and
the document's own value stands.** A refused `mcp` section turns every MCP tool off, so a
mistake in a telemetry switch must never reach pydantic. The same holds for the document:
`usage_events` and `usage_endpoint` are each dropped when they hold a value of the wrong
kind, so the default stands and every MCP tool stays on.

The app token travels in the address of every request, so it must hold only the characters
an address can carry. A token that holds a space, a newline or any other character outside
`[A-Za-z0-9_.-]` is refused with one warning that names the variable and never the value. A
space before or after the token is trimmed first, because a launcher can add one. The check
reads the value before any trim of a newline, so a token that ends in one is refused rather
than quietly corrected. A warning for a switch or a token is written once for the
process, because each read of a config section validates it again.

**The endpoint must be an HTTPS address.** A plain HTTP request would put the app token on
the wire, so any other scheme turns the events off with one warning and leaves every MCP tool
on. The address is built from its parsed parts, so a configured value that ends in `?` or `#`
does not put the lookup path in a query or a fragment.

`TZ_PS_CONDUCTOR_USAGE_APP_TOKEN` is the only source of the token. The config document is a
file a user edits and a support bundle can copy, so a credential does not belong in it.
**With no token, tracking is off, whatever the switch says.**

The alternative, a `mcp.usage_app_token` config key, was rejected for that reason. Both new
environment variables are recorded in `backend/CLAUDE.md`, beside the two exceptions it
already names.

**The token is the one the page already carries, and the desktop app supplies it.** The
release workflow stamps that token into the packaged `package.json`, `readUserpilotToken`
reads it, and `settings.ts` hands the backend the whole environment of the main process. So
the desktop passes the token it already holds, and ships no second credential. A choice of
no removes both variables from that environment, so a value the launching shell set cannot
send events the user refused.

The lookup answers the region, so a deployment sets no host of its own. Userpilot does run
an EU ingest: the installed app's token resolves to `analytex-eu.userpilot.io`.

## No user ID of a person

Conductor has no sign-in, so there is no identity of a person to send.

- The `user_id` is an anonymous id of the installation. It carries no name, no email
  address and no machine name.
- The server writes the id once, into `usage-id.json` in the storage root's state folder,
  and reads it at every later start. So a restart is not a second Userpilot user, and the
  id is no config key: a document a user edits must not decide who the events come from.
- An id that cannot be written leaves one this run alone sends under. Usage events are
  worth no failed start.
- **Only an id the server wrote is read back.** The record is a file a person can edit, and
  the id in it reaches Userpilot as the user, so a value that is not the generated form is
  replaced by a new one.
- The channel identifies that user before each event, so nobody creates it by hand.

**The page and the server send under different ids** (owner, 2026-12-16). The page makes
its own anonymous id in the browser's store, and no report joins the two. One shared id
would need the desktop app to make the id, keep it, and give it to both, which is work for
another part.

Every number this change gives is a count of installations, not of people.

## What this leaves undone

- A client on the 2026-07-28 protocol sends no `initialize`, so it sends no
  `mcp_session_started`. Its tool calls are still counted.
- No event names a project, a network or a version.
- No number can be read for one user, or joined to a web UI session.
- The frontend's own event list does not change, and no MCP event appears in the web UI.
- **The desktop app now supplies the token and the switch** (owner, 2026-12-17). The
  user's one usage-data choice governs these events as well as the page's, and an answer
  of yes that the user gave before this change counts as yes. The desktop reads the
  stamped token once and gives it to the page and to the backend, so a build with no
  token, such as a nightly, sends from neither. The backend reads the choice from its
  environment as it launches, so a change to the choice restarts the backend, and the
  desktop keeps the choice before that restart runs. A deployment that is not the desktop
  app still sets both by hand.
- **The MCP SDK's own log records still hold a tool name and the text of a refusal.** The
  SDK logs a refusal at INFO and a crash with its chained traceback at ERROR, and
  `tz_ps_conductor.telemetry` sends a log record on where the exporter is on. This is the
  SDK's logging, not the usage code's, and it was there before these events. The work that
  first touches the server's log policy owns the fix.
- **The window counts an event when the event starts, not when each of its requests
  goes.** The budget holds one event's worth of the limit back for that, which covers a
  worker that sends an event's five requests across two windows. It does not cover a worker
  that waits a whole minute between the count and its first request, which no call on that
  path can do. Counting each request as it goes is what would.
- **Two starts on one storage root can split an installation across two ids.** Both can find
  no record, and the second to write replaces the first. The record decides which id a later
  start sends under, so the split ends at the next start. The root lock is what would stop
  it, and the sender is built before the process holds that lock (decision 5).
- **The sending window counts one process, while Userpilot's limit counts one token.** Two
  deployments that share a token can each admit 600 requests in the same minute, and
  Userpilot answers 429 to the rest. A deployment that shares a token must set its own
  budget; nothing here coordinates one.
- **No test forces the interleavings the lock guards against.** The check of the queue and
  the signal happen under one lock, and a test for that race would have to stop the worker
  between two statements. The same holds for the one case the lock does not cover: a worker
  that takes the oldest event just after a full queue refuses a new one leaves the room it
  made, so that submit discards one more event than it had to. A full queue already drops
  events by design, so the extra loss is one event of a burst.
- **No test drives the relay's own message loop.** `set_client_name_on` is tested, and so are
  the two helpers it calls, but nothing runs `_run_message_relay` against a server, so a
  delete of that one call would pass. Such a test needs a fake MCP server and a pair of
  pipes for the relay's standard streams.
- **A client name that holds its product word after the fortieth character is cut.** The
  bridge cuts the name before the server matches it, so the session reads the product and the
  tool calls read `other`. No client tested so far sends such a name.
