# A network import failure, in detail

The design of epic #1298. The sections below are its Goal and scope, Why this is not
trivial, Changes by package and Test plan, as the epic wrote them. The `## Decisions`
section stays on the epic.

One correction, which overrides every migration number the sections below give: `main`
took SQLite migrations up to 0028 and PostgreSQL migrations up to 0022 while the epic was
open. The import's migrations are SQLite 0029 and PostgreSQL 0023, and the export's are
SQLite 0030 and PostgreSQL 0024.

## Goal and scope

When a network import fails, the app must tell the user why, in enough detail to fix the file. The user must see:

- which component type, component and attribute caused the failure, when the file names one;
- what is wrong with it, in plain words;
- what to do next;
- the warnings that the import logged before it stopped.

The scope is the network file import: **Import model** in the New network dialog, a dropped network file, and a dropped folder. The component file import is not in scope (decision 1).

The epic does not make more files import. #515 (structured snapshots, misaligned series) and #846 (a refused required value) do that. This epic makes the failures that remain readable.

## Why this is not trivial

The facts below were checked against `main` at `af2cbfdce` on 2026-11-24. The check before it was at `11ca2ca5` on 2026-11-12; the section "What `main` changed since 2026-11-12" lists what moved.

**Today the user sees one fixed sentence and the text of a Python exception.** The dialog alert shows `importFailureWords(failed)` and then `failed.error` (`frontend/src/features/networks/new-network-dialog.tsx:895-898`). For a file that reads but cannot be modelled, the sentence is "The file reads, but holds a network that cannot be modelled here." (`frontend/src/features/networks/network-import.ts:170`). #1016 recorded what follows it:

```
1 validation error for ComponentModel
name
  Value error, name 'Gunfleet_Sands_II\xa0' has leading/trailing whitespace [type=value_error, input_value='Gunfleet_Sands_II\xa0', input_type=str]
    For further information visit https://errors.pydantic.dev/...
```

That example is out of date: #1028 fixed the whitespace case on 2026-10-21. But the path that made it is still there, and other failures take it.

**The server throws away the structure before it stores the failure.** An import is a durable job of two steps. `read_staged_file` reads the file (`backend/src/tz_ps_conductor/network_imports.py:165-174`) and `save_read_network` saves the network (`network_imports.py:176-188`). Each one catches every exception and calls `_build_failure`. `_build_failure` maps the exception to one `ImportFailureReason` by its class (`network_imports.py:45-52` and `:349-373`) and keeps only the text that `_build_detail` returns (`network_imports.py:376-383`), which is the exception's `str()` with the staged path replaced by the name the user uploaded. The job stores that string as `ImportOutcome.detail`, and `GET /imports/{id}` answers it as `error`.

- **A pydantic `ValidationError` loses its fields.** The generic fallback builds `ComponentModel(**metadata)` outside any handler (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/statics.py:399`). The component type and name are in scope on that line, but the error does not carry them. A `ValidationError` is a `ValueError`, so the last row of `_REASON_BY_ERROR` turns it into `network-file-unreadable` (`network_imports.py:52`).
- **A pydantic `loc` does not name the component, and its shape depends on the model.** The PyPSA models are a union tagged by type, so a refused `p_nom` has `loc = ('Generator', 'p_nom')`. The generic `ComponentModel` is not tagged, so a refused name has `loc = ('name',)`. Only the code that called pydantic knows which shape it gets.
- **A typed error with located problems is flattened.** `InvalidNetworkValuesError.problems` holds `Inconsistency(component_type, name, attribute, message)` items. The import keeps only its `str()` (`backend/libs/tz_ps_models/src/tz_ps_models/errors.py:151-157`).
- **Two failures are bare `ValueError`s with the location in the text only.** A MultiIndex time axis (`backend/libs/tz_ps_models/src/tz_ps_models/values.py:188`) and a misaligned series (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/dynamics.py:181`). Both break the backend rule "Each package raises its own typed errors, never a bare `ValueError`" (`backend/CLAUDE.md`, Errors).
- **The translate step stops at the first fatal problem.** It builds the components (`statics.py:355` and `:399` raise), then sets the timesteps (`values.py:188` raises), then attaches the series (`dynamics.py:181` raises). Only the save check, `NetworkModel.validate_values()`, collects every problem (`tz_ps_models/network.py:720`).

**Two of the three failure views drop even the text.** The toast for a background or dropped import shows only the sentence (`frontend/src/features/networks/import-toasts.ts:69-80`). A folder import's row shows only the sentence (`frontend/src/features/networks/folder-import.ts:89`). The toast has one action slot (`frontend/src/lib/progress-toast.ts:10`), which "Choose format" and "Import as" already use (`import-toasts.ts:83` and `:49`).

**The warnings of a failed import are kept but not shown.** A failed import keeps the warnings that it logged before the failure (`core-api.yaml`, `NetworkImport.warnings`). `ImportedSummary` takes a `Network` and renders on the network page (`frontend/src/features/networks/imported-summary.tsx:26`), and its warning list is `:100-126`. A failed import saves no network, so the summary shows no warnings.

**A detailed failure changes four stored or published shapes.**

- `NetworkImport` is in the published contract. A new field is a contract change, and both frontends depend on the SDK that `frontend-sdk/` generates from it.
- `ImportOutcome` is the result of a DBOS step. A change to it needs a bump of `APPLICATION_VERSION`, now `"24"` (`backend/libs/tz_ps_durable_runner/src/tz_ps_durable_runner/runtime.py:112`).
- The SQLite import store keeps the outcome in columns. A new field needs SQLite migration 0026 (the last is `0025_keep_the_run_values_key_of_a_run_s_handovers.py`).
- The PostgreSQL import store keeps the same columns in the warehouse's database. A new field needs PostgreSQL migration 0020 (the last is `0019_keep_the_run_values_key_of_a_run_s_handovers.py`).

## Changes by package

These follow the decisions.

- `contracts/openapi/core-api.yaml`:
  - a new schema for one located item, with `type`, `component_type`, `name`, `attribute` and `message`. It is named for the item, not for the resource (decision 12), so the export reuses it. Its `type` is a free string, as `WriteWarning.type` is (decision 18).
  - a `problems` field on `NetworkImport`, carrying that schema. It is required and empty until the import ends, as `warnings` is (`core-api.yaml:3326`), so both apps' mock fixtures carry it and `make check` checks them (`Makefile:50`).
  - `NetworkImport.warnings` carries that same schema in place of `WriteWarning` (decision 16). A problem and a warning hold the same five members, and the `type` slug says which list an item belongs to, so one schema serves both and the PR review settles its spelling. `WriteWarning` keeps its one general `location` for the component write and the timesteps slice.
  - the `ImportFailureReason` text says that `invalid-network-values` also covers a file whose content the translate step refused.
- `tz_ps_models`:
  - a model for one located item beside `NetworkFileWarning` (`backend/libs/tz_ps_models/src/tz_ps_models/network_import.py:42`), and `problems` on `ImportOutcome` (`network_import.py:91`);
  - `InvalidNetworkFileError(ModelsError)`, which carries the problems;
  - the reader of the untagged `ComponentModel` errors only (decision 17). Each framework reads its own tagged errors, so `find_invalid_fields` stays in `tz_ps_pypsa` (`invalid_values.py:21-33`) and no package learns another's model shape. Either reader answers one problem for each refused attribute, not one for each pydantic error: a series-capable attribute is a union, so pydantic raises one error for each member, and a bad `efficiency` gives five errors of which four name a type the file never used. 45 of the Generator's 48 attributes are unions. `find_invalid_fields` already keeps the first message for each field (`invalid_values.py:33`), and the problem list follows it;
  - the problem collector, with the cap of 100 as a constant beside it. Each step answers its problems and the translate step's entry function accumulates them (decision 19), as `validate_values` builds a local list and raises once (`network.py:720`). No public seam changes;
  - the stripped pydantic summary, moved from `_run_records._build_problem_summary`;
  - a typed error for a structured time axis in `values.py`, in place of the bare `ValueError`.
- `tz_ps_pypsa`: the generic fallback (`statics.py:399`) and the misaligned series (`dynamics.py:181`) answer a problem instead of raising, and the pass carries on. The refused required value (`statics.py:355`) already raises `InvalidNetworkValuesError` with a location, and answers its problems instead. A structured time axis stops the translate step at once. `import_pypsa_network` accumulates what each pass answered and raises `InvalidNetworkFileError` at its end. Each `message` holds the facts and the remedy. `invalid_values.py` stays here (decision 17).
- `tz_ps_files_pypsa`: no change. `loader.py` reads the file into a `ReadNetwork`; the translate step stays in `tz_ps_pypsa`, behind `Framework.import_network` and `import_pypsa_network` (`statics.py:414`), which raises `InvalidNetworkFileError` at its end.
- `tz_ps_calliope`: sub-issue 2 replaces its bare raises with one typed error carrying no problems, so the contract class passes at that rung; sub-issue 5 gives them locations (decision 13). The bare raises are a `ValueError` at `__init__.py:81`, a `TypeError` at `__init__.py:99` and a `ValueError` at `import_network.py:255`; `component_classes.py:79` re-raises a synthesised pydantic `ValidationError`, which the `loc` reader of decision 17 fits. `tz_ps_files_calliope` holds only the loader and the writer, so it does not change.
- `tz_ps_testing`: a translate-step contract class, which feeds a framework bad files and checks that it raises only `InvalidNetworkFileError` or `InvalidNetworkValuesError`. Its name does not start with `Test`, so pytest collects nothing there and each framework's own suite subclasses it, as `object_store_contract.py:1-5` says. That also keeps the Calliope subclass in a path that names Calliope, which `backend/conftest.py:24-26` marks for the one shard that installs Calliope.
- `tz_ps_conductor.network_imports`: `_build_failure` maps `InvalidNetworkFileError` to `invalid-network-values`, and turns both typed errors into problems. Both durable steps, `read_staged_file` and `save_read_network`, reach it already. A `ValidationError` writes `error` in the stripped form. The logging does not change.
- `tz_ps_durable_runner`: `APPLICATION_VERSION` to `"25"`.
- `tz_ps_datawarehouse`: SQLite migration 0029 and PostgreSQL migration 0023 add a `problems` column, JSON text as `warnings` is (`sqlite/_migrations/versions/0008_record_an_imports_warnings.py:20`), serialized by a `TypeAdapter` as `serialize_warnings` does (`_import_records.py:27-31`); `_import_statements` and `_import_records` read and write it. The list is capped and read only, so no child table: a join on every import read buys nothing.
- `tz_ps_http`: `schemas.NetworkImport` (`backend/libs/tz_ps_http/src/tz_ps_http/schemas.py:1045`) and `_build_import_resource` (`routes.py:3840`) answer `problems`, and answer each warning's three fields instead of joining them into `location` (`routes.py:3862-3869`). The `location` property on `NetworkFileWarning` (`network_import.py:56-62`) stays, because the component write and the timesteps slice still use `WriteWarning`.
- `tz_ps_conductor.network_exports` and its stores, in sub-issue 4: `ExportOutcome.problems`, the writer's refusals as located problems, SQLite migration 0030, PostgreSQL migration 0024, a second `APPLICATION_VERSION` bump, and the export's own failure view. It reuses the item schema and the accumulator (decision 12).
- `frontend-sdk`: regenerate from the contract with `make -C frontend-sdk api`, then `make refresh`, and commit both apps' lockfiles. `make check` at the root runs `frontend-sdk drift` (`Makefile:45`), so a contract change with no regeneration fails the gate.
- `frontend/src/features/networks`:
  - an `ImportFailureDetail` view: each problem with its type, name, attribute and the server's message; the kept warnings in a closed part; the technical detail with Copy, only when `problems[]` is empty;
  - the warning list, moved out of `ImportedSummary` (`:100-126`) into a shared component, reading the three fields rather than splitting a dotted string, as `backend/CLAUDE.md:428-431` requires;
  - the dialog alert shows the view in place; the toast and a failed folder row open it;
  - `FolderImportStatus` keeps the whole `NetworkImport` of a failed row.
- `frontend-next/src/features/networks`: the detail view in the pattern of `refusal-notice.tsx` or `read-failed.tsx`, which the epic chose so that no builder decides an undrawn state (decision 11). Its share is the dialog body of `import-network-dialog.tsx` (`:636-644`) and its toast (`:205-211`); it has no folder import, and `imported-tile.tsx` (`:60`, `:87-94`) already lists an import's warnings and moves to the three fields with it.

The problem `type` slugs. The contract does not list them (decision 18), so this table is the record and moves into the spec:

| Slug | Raised by |
| --- | --- |
| `attribute-refused` | a component that the framework refuses (one problem for each refused attribute, never one for each pydantic error) |
| `value-required` | a refused value that the component cannot be built without |
| `series-misaligned` | a series whose rows do not match the timesteps |
| `component-missing` | a series the file holds for a component it does not hold |
| `structured-timesteps` | a time axis of pairs, such as `(2030, 2030-01-01 00:00)` |
| `value-inconsistent` | an `Inconsistency` from the save check |
| `reference-unresolved` | an `UnresolvedReference` from the save check |
| `more-problems` | the last item after the cap, per decision 6 |

A failed export answers the same item schema, so its writers' slugs join the same record.
Each is a writer's own, and `more-problems` above is the one slug both jobs' lists hold,
because one accumulator counts what either list left out:

| Slug | Raised by |
| --- | --- |
| `constraint-unresolved` | a custom constraint the format's writer cannot write |
| `timesteps-undated` | a time axis a format can only write as dates |

Each job words that count itself: an exporting user has no file to import again.

A problem's `message` says what is wrong and what to do next, and nothing more. The three
fields carry the place, so the message never names the component type, the name or the
attribute again: a client renders the place and then the message, and a message that
names its own place says it twice. The message reads as a sentence and opens with a
capital, because a client also renders it alone. A diagnosis that opens with a value the
file holds keeps that value as the file wrote it.

**A warning follows the same rule.** Decision 16 gives a warning the same three fields,
and decision 8 shows both lists in one view, so a warning that names its own place says
it twice as a problem did. Two kinds of word are not a repeat of the place:

- a value the file holds, which the message quotes as the file wrote it;
- a key of the file, where a warning is located at a part of the file rather than at a
  component. `constraints` and `meta` are those parts, and their words name the key the
  reader read.

A reason a library wrote, such as a `Parameter` refusal, opens with the attribute. The
reader takes that opening off, because the location carries it.

## Test plan

The scenarios go in `backend/tests/features/`, the old suite, and #2172 of epic #1303 converts them with the rest (decision 15).

A check that names a route, a status code, a media type, a JSON body or a problem slug is plain pytest under `backend/tests/contract/`, never a scenario (`backend/CLAUDE.md`, Tests). The rows below follow that split: a scenario states what the user gets, and a contract test pins the field and the slug.

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A file whose component a framework model refuses fails with a problem that names the type, the name and the attribute | BDD scenario in `backend/tests/features/` |
| A file with a misaligned series fails with a problem that names the type and the attribute | BDD scenario, as above |
| A file with a structured time axis fails with one problem of its own `type`, and no `series-misaligned` problems | BDD scenario, as above |
| A file that holds a refused required value lists each refused value as a problem | BDD scenario, as above |
| A file with a refused component and a misaligned series lists both problems in one import | BDD scenario, as above |
| One bad value of a union-typed attribute answers one problem, not one for each union member | Unit test of the `loc` reader |
| A file with more than 100 problems answers 100 problems and one `more-problems` item | Unit test of the collector |
| A `more-problems` item renders with no component type, name or attribute | Vitest of the detail view |
| Every framework's translate step raises only `InvalidNetworkFileError` or `InvalidNetworkValuesError` for a bad file | A translate-step contract class in `tz_ps_testing`, subclassed by each framework's suite |
| The failure reason of a typed failure is `invalid-network-values` | Contract test in `backend/tests/contract/`, because it names a slug |
| A file the reader cannot open answers `load_failure_reason`, no problems, and a remedy the server wrote | Contract test, because it names two fields (decision 14) |
| The raw text holds no pydantic URL or input | Contract test reading `error` on `GET /imports/{id}` |
| A failed import recorded before the change still reads, with no problems | `tests/test_migration_0029.py` and `tests/test_postgresql_migration_0023.py` in `tz_ps_datawarehouse`, as `test_migration_0023.py` is written |
| The served OpenAPI matches the contract | `backend/tests/features/api_contract_conformance.feature` |
| The dialog shows each problem with its type, name, attribute and message | Vitest of `ImportFailureDetail` |
| The technical detail shows only when there are no problems | Vitest of `ImportFailureDetail` |
| A failed toast and a failed folder row open the same detail | Vitest of `import-toasts.ts` and `import-progress-list.tsx` |
| A failed import shows the warnings it kept | Vitest of `ImportFailureDetail` |
| Each warning answers its component type, name and attribute apart, not a dotted `location` | Contract test (decision 16) |
| A warning renders from the three fields, with no string split | Vitest of the shared warning list |
| A user drops a bad file and reads why it failed | Playwright journey in `frontend/e2e/` |
| `frontend-next` shows the same problems in its import dialog | Vitest of `import-network-dialog.tsx` (decision 11) |
| The Calliope translate step raises a typed error for a bad file | Its subclass of the contract class, in a path that names Calliope (sub-issue 2) |
| A Calliope import answers problems that name the component type, name and attribute | BDD scenario in `calliope_file_import.feature` (sub-issue 5) |
| A failed export answers the same located problems | BDD scenario and a contract test (sub-issue 4) |
