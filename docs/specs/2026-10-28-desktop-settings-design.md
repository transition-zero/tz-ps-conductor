# Desktop settings window

Owner: @jdunkerley. Designed in chat on 2026-10-28.

## Why

The desktop app starts the backend with one config document, but a user can change the
backend's settings only by editing that JSON by hand. Two of those settings now hurt:

- **A solve is capped at 4 GB.** `compute.solve_memory_limit_bytes` defaults to 4 × 1 GB
  (`backend/src/tz_ps_composer/compute_config.py`), which stops real solves on machines
  that have far more memory.
- **The storage folder and the number of parallel solves** cannot be changed from the
  app.

## Goals

- **A settings window in the desktop app** that edits the backend's settings a user needs,
  and applies them by restarting the backend.
- **A memory default that fits the machine,** in the backend, so every way of running
  Composer gets it: the desktop app, `make serve` and Docker.

## Non-goals

- **No settings page in the web UI.** The hosted version never shows these settings.
- **No moving of data** between storage folders.
- **No control for the DuckDB memory limits** (`compute.memory_limit_bytes`,
  `storage.duckdb_memory_limit_bytes`). They are internal.
- **No control for the port, host, allowed origins, the largest import size**
  (`http_server.max_import_bytes`, which the frontend repeats), or
  `updates.check_releases` (the app's update channel covers it).

## Anti-goals

- **Saving never throws away a running solve without asking.**
- **The window never writes a config that the backend then refuses at start.** Validate
  first.

## Decided (owner, 2026-10-28)

1. **Its own window,** opened from the app menu as Settings… with ⌘, (Ctrl+, on Windows and
   Linux). It has four tabs: **Storage**, **Solving**, **Diagnostics** and **Advanced**.
   Mockup A at `.superpowers/brainstorm/24190-1793185083/content/settings-layout.html`.
2. **Changing the storage folder switches only.**
   - The app starts using the new folder and leaves the old one as it was.
   - The window says "Composer does not move your data. It stays in <old folder>." and
     offers Show in Finder (Show in Explorer on Windows, Show in Files on Linux) for both
     folders.
3. **Save and apply while solves run: warn, and offer to wait.**
   - The window says: "2 solves are running. If you apply now, they start again from their
     last checkpoint.", with **Apply now** and **Apply when they finish**. When the runs
     cannot be counted, it says so and offers the same choice.
   - When the owner chooses to wait, the app restarts the backend once nothing is
     running. Until then, the window shows that settings are waiting to apply.
4. **These other settings are in:**
   - **Storage:** version history on or off (`storage.warehouse_kind`: `GIT` or
     `NON_VERSIONED`), and `storage.git_path` as "Git program", shown only when it is set
     or no git is installed.
   - **Diagnostics:**
     - log detail and the log file (`logging.file`; decision 14 below says which keys);
     - the existing "Open Logs";
     - usage data (`telemetry.enabled`), and its `telemetry.endpoint` under Advanced.
   - **Advanced:** solve retries (`durable.max_attempts`, `durable.backoff_seconds` and
     `durable.backoff_rate`).

### Part 1: the backend memory default

Design items 2–4 are built in part 1's PR, not in the settings window's.

2. **Memory is a budget for all solves together.**
   - The default is 80% of the memory the backend can see, shared across the parallel
     solves. Each solve gets budget ÷ parallel solves, but at least 4 GiB, with the floor
     capped at 80% of the memory the backend can see (owner, 2026-10-28). The solves
     together may then use more than the budget.
   - The window shows the budget, and under it a live line: "Each solve may use up to
     12.8 GB."
3. **Parallel solves (`durable.worker_concurrency`) default to 2,** not 4.
4. **The backend computes the default,** not the desktop app. When no
   `compute.solve_memory_limit_bytes` is set, it is 80% of the memory the process can see,
   divided by `durable.worker_concurrency` plus one (the measures backfill's process), and at
   least min(4 GiB, 80% of that memory).
   - In a container, "the memory it can see" is the cgroup limit: v2 `memory.max`, v1
     `memory.limit_in_bytes`. Otherwise it is the machine's total.
   - `compute.memory_limit_bytes` must stay below the solve limit, as
     `ComputeConfig`'s validator requires. Derive it so that it does on a small machine.

## The window

| Tab | Controls |
| --- | --- |
| Storage | Data folder (path, Change…, Show in Finder); version history On/Off; Git program (path, Choose…), when set or when no git is installed |
| Solving | Solves at once (stepper, 1–n); memory for all solves (% of the machine's memory, with "of 32 GB"); the line "Each solve may use up to X GB" |
| Diagnostics | Write a log file On/Off; Open Logs; log file detail (Errors, Warnings, Info, Debug); send telemetry On/Off; product tips and surveys On/Off, a desktop preference that saves at once and restarts nothing |
| Advanced | Telemetry endpoint; under "When a solve fails": tries, first wait (seconds), multiply each wait by |

- **Buttons:** Cancel and Save and apply. Save is disabled until something changes.
- **Inline validation** sits on each control, as `frontend/CLAUDE.md` asks: a folder that
  cannot be written to, a percentage outside 10–95, solves at once below 1. It copies
  `FieldControl`'s look, a coloured border and an icon whose tooltip holds the message, not
  its code.
- **No help text** beyond what a control needs (owner's standing preference).

## Where the settings are kept

The window writes into the same config document `serve` reads:
`TZ_PS_COMPOSER_CONFIG`, or else `~/tz-ps-composer/config.json`
(`desktop/src/config-document.ts`, `readConfigSource`).

- It keeps every key it does not own unchanged.
- One file means a hand edit and the window never disagree, and `make serve` uses the same
  settings.
- **Our call:** in that file, not the app's own `preferences.json`. If
  `TZ_PS_COMPOSER_CONFIG` holds JSON rather than a path, the window is read-only and says
  why.
- **Each launch reads the document again,** a restart after a crash as well as one after a
  save, and works out the log folder from it then. The app once read it at start only, so a
  restart would have run with the old settings, and Open Logs would have opened the old
  folder after a folder change.

**The memory budget is stored as a fraction** (for example `compute.solve_memory_fraction`).
The per-solve bytes are worked out at start, so the setting stays right on another machine
and after the number of parallel solves changes.

- An explicit `solve_memory_limit_bytes` still wins.
- **Our call; the builder confirms the key name** against `backend/CLAUDE.md`'s config
  rules (one key per package, and an unclaimed key is ignored silently).

## Settled from the builder check (our calls, for the owner to check)

### Part 1, builder checks 1–3

1. **Where the default is computed: the composition root.**
   - `ComputeConfig` and `DurableConfig` are separate keys, and nothing below the root reads
     config (`backend/CLAUDE.md`, "Config"). So the root reads both, plus the memory it can
     see, and works out the per-solve bytes: `ComputeConfig` gains a method that takes the
     concurrency and the visible memory.
   - The method is unit-tested with fakes, at `ComputeConfig`'s public boundary.
2. **The default of 2 applies to every deployment.** It is `DurableConfig`'s default, as
   the owner chose the backend over the desktop app (part 1's design item 4).
3. **The query limit** (`compute.memory_limit_bytes`), when unset, is the smaller of 1 GiB
   and a quarter of the solve limit. A set `solve_memory_limit_bytes` is otherwise kept as
   given, but one below 4 bytes is refused, as a quarter of it would be 0.
   - A set value at or above the solve limit is refused at start, as today, naming both.
   - When the visible memory leaves a solve under 256 MiB, start-up refuses with a message
     naming the memory it saw.

### Decisions 5–11

5. **The window's preview reads `os.totalmem()`.** The desktop app's backend runs on the
   same machine, so no endpoint is needed. It shows decimal GB to one decimal place.
   - **The rule:** per solve = max(fraction × memory ÷ (solves at once + 1), min(4 GiB, 80% of
     the memory)); query limit = min(1 GiB, per solve ÷ 4). The 80% in the floor is fixed,
     not the fraction (owner, 2026-10-28).
   - When (solves at once + 1) × per solve passes 80% of the memory, the Solving tab warns, for a
     hand-set `compute.solve_memory_limit_bytes` too. When a
     solve would get less than 256 MiB, the count is refused on its control, as the backend
     refuses it at start.
   - The window and the backend each implement it, and a test on each side pins the same
     example machines: 8, 16 and 32 GiB, and the 4 GiB machine and 2 GiB container.
   - Not a backend endpoint: that would be a contract change, and it shows nothing while the
     backend is down, which is when a rollback or a wait leaves the window open.
6. **Keys:**
   - The window writes `compute.solve_memory_fraction`, `durable.worker_concurrency` and
     the other keys it owns only for a control the user changed, and only when the value
     differs from the default. It removes a key that is set back to its default. Writing
     every owned key on each save would pin today's defaults into the file, so a later
     default would never reach that user.
   - **When the file sets `compute.solve_memory_limit_bytes` by hand,** the memory control
     shows that value as fixed, "set in the config file", with a **Use a share of memory**
     button that removes the key.
   - **No limit** (#1315), a button beside the share, writes
     `compute.solve_memory_unlimited: true` and removes a hand-set
     `solve_memory_limit_bytes`, which the backend refuses beside it. It also sets
     **Solves at once** to 1 and disables it, since the backend refuses no limit beside
     more than one solve. The control then shows "No limit", warns that a large solve may
     use swap and take a long time, and offers **Use a share of memory**; the "Each solve
     may use up to" line is hidden.
   - The builder reads `logging.file`'s sub-keys (`path`, `level`) from
     `FileLoggingConfig`.
   - Two keys mean something different missing and set:
     - with no `storage.warehouse_kind` the backend falls back to `NON_VERSIONED` when git
       is missing, and a `GIT` the document names does not. A kind the user did not touch
       is left as it is, and one the user changes is written, `GIT` too.
     - `NON_VERSIONED` refuses `storage.git_path`, so turning history Off removes it.
7. **When the window is read-only, or creates the file:**
   - If `TZ_PS_COMPOSER_CONFIG` holds inline JSON, the whole window is read-only. "Inline"
     is the test the app already uses: the value parses as JSON.
   - If `TZ_PS_COMPOSER_DESKTOP_ROOT` is set, the folder control is disabled, naming the
     variable, which overrides `storage.root_path`.
   - A missing file is created at `~/tz-ps-composer/config.json`, the backend's own default.
   - An unreadable file makes the window read-only, with the parse error and Open in
     Editor. The app does not write a copy beside it, which would hide the user's broken
     edit.
   - A rewrite keeps every key, but not the formatting.
8. **"Apply when they finish":**
   - The file is written on Save. A crash restart before the solves finish therefore picks
     up the new settings early, which is accepted.
   - The pending restart is held in memory. Quitting the app makes it moot, since the next
     launch reads the file.
   - "Running" means queued or running, as the update-on-quit check already counts.
   - The app polls every 10 s. While the backend is down, the window says "Composer
     applies these settings when its server answers."
   - The restart starts the backend on the file as it stands, without writing it again.
9. **A failed restart rolls back.**
   - Before writing, the app keeps the previous document.
   - If the restarted backend exits before it listens, with any code, the app restores the
     previous document, starts the backend again, and shows a fixed sentence for the exit
     that names the settings that changed: another Composer holds the folder (4), the
     server refused them (2 or 3), or it stopped as it started (any other exit). The
     backend's last error line goes to the log only. The app does not quit.
   - The backend starts again whatever happens: when the new document cannot be written,
     the window says so and the previous one stays; when the previous one cannot be put
     back, the window says that instead.
   - Any code, not only 2 and 4: most of the keys the window writes are read in uvicorn's
     lifespan, and a refusal there exits with 3, uvicorn's `STARTUP_FAILURE`, as a folder
     that cannot be used does. A real crash just after a save is rolled back too, which
     costs only that save. `serve`'s exit codes are unchanged.
10. **The port is kept across the restart.** The restart is a stop, then a start, which
   recalls the port from `PortMemory`, so the web app keeps its browser storage. A new
   storage folder does not change the origin. If the port was taken in the meantime, the
   supervisor retries once on any port, the only case where the origin changes.
11. **The window checks the folder before saving:**
    - it exists, or can be created;
    - it can be written to;
    - it is not inside the old folder, nor the old folder inside it.

    It checks a git program the save names, or turns history on with, the same way: the
    path is a program it can run, or, with no path, git is installed.

    "Held by another Composer" is caught by the rollback in 9, not checked twice: the lock
    can still be taken between the check and the restart.

## The desktop app (decided by the owner, 2026-10-28)

12. **How the window is built:** a second `BrowserWindow` loading a small page in
    `desktop/src/settings-window/`.
    - Plain HTML, CSS and TypeScript, with no framework, compiled by `tsc` and loaded with
      `loadFile`. A renderer tsconfig adds DOM to its `lib`, and the build copies the
      `.html` and `.css` into `dist/`.
    - Its own sandboxed preload (`.cts`, as `preload.cts` must be) exposes
      `window.settings`. Its IPC handlers answer only that page's `file://` URL, and
      `keepToBackend` lets that URL through.
    - One instance: the menu item focuses it when it is already open.
    - No new dependency, and it works while the backend is down. Not a route in the web
      app, which the backend it restarts serves and the hosted version must never show.
13. **How it shares the frontend's look:** a small stylesheet of its own, copying the
    frontend's colour tokens and radius (`frontend/src/ui/styles.css`). It switches light
    and dark with `prefers-color-scheme` and uses the system font. A token change in the
    frontend reaches the window only when someone copies it.
14. **Log detail sets `logging.file.level`,** which is what the user reads through Open
    Logs; the console goes to the app's stdout, which a user never sees.
    - The backend makes `logging.file.path` optional, so `{level}` alone logs under the
      storage root and follows a folder change.
    - Write a log file On removes `logging.file`, or keeps a hand-set path; Off writes
      `"file": null`.
15. **Telemetry needs an endpoint.** `telemetry.enabled` with no `telemetry.endpoint` is
    refused at start, and the endpoint has no default. "Send telemetry" under Diagnostics
    is disabled until an endpoint is set under Advanced, with the reason as a plain hint
    beside it.
16. **Where Settings… sits:** on macOS, the app menu written out in full, with Settings… ⌘,
    after About. On Windows and Linux, the File menu written out in full, with Settings…
    Ctrl+, above Quit (or Exit). The roles `appMenu` and `fileMenu` take no extra item.
17. **How the app counts queued and running solves:** `countRunsInProgress` reads every
    page of `GET /api/runs`, as the update-on-quit check did, and that check is built on
    it. One request per 200 runs on each poll; a `status` filter on the endpoint is a
    follow-up if the paging shows up.
18. **The window checks each key it owns** against the backend models' rules, and the
    rollback in 9 catches the rest, such as a bad hand edit to a key it does not own:
    - `durable.worker_concurrency` and `durable.max_attempts` at least 1,
      `durable.backoff_seconds` at least 0, `durable.backoff_rate` at least 1;
    - `compute.solve_memory_fraction` from 0.1 to 0.95;
    - a log level the backend knows;
    - an HTTP endpoint with no credentials, query string or fragment;
    - `storage.git_path` only with history on.

    Not a `check-config` subcommand: that is a Python start-up on each Save, and one more
    exit contract to keep.
19. **Solves at once runs from 1 to the logical CPU count** (`os.availableParallelism()`).
    The backend takes any count from 1, so a count the save does not change is not held
    to the CPU count.
20. **The settings file stays inside the default storage folder.** When the folder is
    switched away from the default, the window says "Your settings stay in
    ~/tz-ps-composer/config.json. Do not delete that folder.", so deleting the old folder
    does not surprise the user. Not Electron's `userData`: that would split the settings from
    what `serve` reads.

## Tests

- The backend default: a unit test of `ComputeConfig` at its public boundary, with a fake
  cgroup file and a fake machine total.
- The desktop app, with the desktop suite's existing tools: the document read and written
  (`config-document.spec.ts`), a restart that reads it again (`settings.spec.ts`), a
  rollback after an exit before listening, with codes 2, 3 and 4 (`settings-apply.spec.ts`,
  against the fake backend), the window and its wait-then-apply flow (`app.spec.ts`).
