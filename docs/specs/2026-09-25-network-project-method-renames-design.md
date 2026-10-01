# Rename Network and Project methods to the naming vocabulary

Date: 2026-09-25

Part of #280, which makes `tz_ps_composer` straightforward to use from a notebook. Issue #307.

## Summary

Five method names on `Network`, `NetworkModel`, `Project` and `ProjectFactory` repeat their argument or their class. This change renames them to follow the naming vocabulary in `backend/CLAUDE.md`. It changes names only. Behaviour, return types and the HTTP contract stay as they are.

The renames land before the rest of #280, so the later diffs show behaviour changes and not renames.

## Why

The #280 design sets a style for notebook code in which each operation has one short name:

```python
net = Network.load_network_file("pypsa", "model.nc")
generators = net.list_components("Generator")
project = Project.get("examples")
```

Three kinds of name do not fit that style:

- `list_components_of_type(component_type)` says "of type" twice, because the argument is the type.
- `Project.create_project` and `Project.get_project` repeat the class. `Framework.get` already uses the shorter form.
- `get_current_network` reads a whole network from storage. In the vocabulary, `get_` fetches one existing thing by key, and `load_` names a whole model read from a source.

## Scope

In:

- the five renames below, with no deprecated aliases;
- every caller in `backend/src`, `backend/libs`, the tests, `backend/test_book.ipynb` and `docs/examples/pypsa/example-3/import_a_preconstructed_model.ipynb`;
- the method names in `backend/CLAUDE.md` and the design documents in `docs/specs/`;
- test function names that carry an old method name.

Out:

- The `_by_name` component methods. Merging them into overloads changes behaviour, so it belongs to the core #280 work.
- `ProjectFactory.list_projects`, `get_project_record` and `list_project_records`. See "Deferred work".
- Every HTTP route function and operation id. They are named after HTTP operations, not Python methods.

## The renames

| Old name | New name | Why |
|---|---|---|
| `Network.list_components_of_type(component_type)` | `Network.list_components(component_type)` | `_of_type` repeats the argument. The type stays required, because `net.components` already answers every component. |
| `NetworkModel.list_components_of_type` | `NetworkModel.list_components` | Keeps the two layers in step. |
| `Project.create_project` and `Project.get_project` (classmethods) | `Project.create` and `Project.get` | `_project` repeats the class. |
| `ProjectFactory.create_project` and `ProjectFactory.get_project` | `ProjectFactory.create` and `ProjectFactory.get` | The same reason, so the factory and the classmethods read alike. |
| `Network.get_current_network()` | `Network.load_current_network()` | It reads a whole network from storage. |

`list_components` keeps both overloads. A string or `ComponentType` answers `list[ComponentModel]`. A component class answers a list of that class, so `list_components(Bus)` is typed `list[Bus]`.

## Names that stay

These names match a renamed method and must not change:

| Name | Where | Why it stays |
|---|---|---|
| The route functions `create_project` and `get_project` | `tz_ps_http/routes.py` | They are HTTP handlers, named after their operations. Each sets its `operation_id` explicitly, so the contract does not depend on the function name. |
| The route function `list_components` | `tz_ps_http/routes.py` | It already has the new name. |
| The operation ids `create_project`, `get_project` and `list_components` | `contracts/openapi/core-api.yaml` | The published contract does not change. |
| The test helper `create_project(client)` | `backend/tests/steps/api_client.py` | The helpers in that module are named after the HTTP operations they call. |

The functions in this table are defined at module level and called without a dot. Each renamed method is defined in a class, and every caller reaches it through a dot. That difference separates the two sets.

## How the rename is applied

The rename works by call site, not by a word-for-word replace:

- `.list_components_of_type` becomes `.list_components`.
- `.get_current_network` becomes `.load_current_network`.
- `.create_project(` becomes `.create(`.
- `.get_project` becomes `.get` when the next character is not a letter, digit or underscore, so `.get_project_record` does not change.

Method definitions are renamed only inside a class. Mentions without a dot, in prose and docstrings, are renamed by hand.

Every dotted receiver of an old name must be a `Project`, a `ProjectFactory`, a `Network`, a `NetworkModel`, or a variable holding one of these. Strict mypy then reports any call the rename misses, across `src`, `tests`, `libs` and both notebooks.

## Relation to #306

#306 designs "a Python API that answers objects by default". It adds methods to `Project` and `ProjectFactory`, and its callers use the names this design replaces. This design applies to that code too:

- **Ruling 11** of #306 keeps the `_project` suffix on `create_project` and `get_project`. This design replaces that part of the ruling. The ruling keeps its text and gains a dated note, so the #306 document still shows what it decided.
- **Ruling 5** of #306 replaces `Project.load_network` with `get_network`. `Network.load_current_network` still takes `load_`, because it reads a whole network from storage, which is what `load_` names in the vocabulary.
- The #306 document uses the new Python method names. Its HTTP route names stay.

## Tests

No test changes what it asserts. A test changes only the method names it calls, and its own name where that name carries an old method name. The syntax tree of each changed Python file, with the old names mapped to the new, must match the tree before the change. The comparison also shows that lines `ruff format` joins differ only in layout.

These checks cover the change:

- The full backend suite passes.
- Strict mypy passes on the source, the tests and both notebooks.
- `test_typed_component_access_typing.py` types `list_components(Bus)` as `list[Bus]`.
- The contract conformance feature passes, `git diff main -- contracts/` is empty, and the three route functions keep their names.
- These searches leave out this document, whose rename table names the old methods. They print only two notes, which name the old methods on purpose:

  - ruling 11's note in `docs/specs/2026-09-25-python-api-objects-by-default-design.md`;
  - the note on this rename in `docs/specs/2026-09-28-rename-project-design.md`.

  The searches:

  ```
  git grep -nwE 'list_components_of_type|get_current_network' -- backend docs ':!docs/specs/2026-09-25-network-project-method-renames-design.md'
  git grep -nE '\.(create_project|get_project)([^A-Za-z0-9_]|$)' -- backend docs ':!docs/specs/2026-09-25-network-project-method-renames-design.md'
  git grep -nE '^[[:space:]]+(def )?(create_project|get_project)[^A-Za-z0-9_]' -- backend/src 'backend/libs/*/src'
  ```

  The third search finds a definition or an alias, such as `create_project = create`, left inside a class. Strict mypy does not report an alias.

No permanent test checks that the old names are gone. mypy and the searches cover the change as it lands. A permanent test would fix seven strings in place, and would not catch the next method that breaks the naming rule.

## Rejected alternatives

- **Keep deprecated aliases.** Aliases keep old callers working, but they leave the old names in the API that #280 shortens. Every caller is in this repository, so no external caller needs them.
- **Rename by a word-for-word replace across the repository.** The route functions and the test helper share the old names and must keep them.
- **Rename with an IDE's symbol-aware refactoring.** It does not reach the notebooks or the Markdown, and each overloaded method needs a separate run.
- **Keep the `_project` suffix, as #306's ruling 11 states.** It leaves `Project.create_project` beside `Framework.get`, which is the inconsistency this change removes.
- **Test `list_components(Generator)` as well as `list_components(Bus)`.** The class overload is generic over the component class, so one class tests it.

## Deferred work

- **The remaining `_project` methods.** With this change, `ProjectFactory` has `get` beside `get_project_record`, and `list_projects` beside `list_project_records`. `backend/CLAUDE.md` calls `get(name)` and `get_project_record(name)` a pair, which the names do not show. A follow-up sub-issue of #280 covers them. Following `NetworkWarehouse.get_record` and `.list_records`, the likely names are `get_record`, `list` and `list_records`.
- **Typing of `NetworkModel.list_components`.** It has its own overloads, and no typing test covers them. This change leaves that as it is.
