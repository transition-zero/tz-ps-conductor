# Rename Network and Project methods to the naming vocabulary

Date: 2026-09-25

Part of #280, which makes `tz_ps_composer` straightforward to use from a notebook. This is issue #307, delivered by PR #314.

## Summary

Five method names on `Network`, `NetworkModel`, `Project` and `ProjectFactory` repeat their argument or their class. This change renames them to follow the naming vocabulary in `backend/CLAUDE.md`. It changes names only. Behaviour, return types and the HTTP contract stay as they are.

The renames land first, so the later #280 work shows behaviour changes in its diffs and not renames.

## Why

The #280 design sets a style for notebook code in which each operation has one short name:

```python
net = Network.load_network_file("pypsa", "model.nc")
generators = net.list_components("Generator")
project = Project.get("examples")
```

Three kinds of name get in the way of that style:

- `list_components_of_type(component_type)` says "of type" twice, because the argument already is the type.
- `Project.create_project` and `Project.get_project` repeat the class. `Framework.get` already follows the shorter pattern.
- `get_current_network` reads a whole network from storage. In the vocabulary, `get_` fetches one existing thing by key, and `load_` names a whole model read from a source.

## Scope

In:

- the five renames below, with no deprecated aliases;
- every caller in `backend/src`, `backend/libs`, the tests, `backend/test_book.ipynb` and `docs/examples/pypsa/example-3/import_a_preconstructed_model.ipynb`;
- the method names in `backend/CLAUDE.md` and the design documents in `docs/specs/`;
- test function names that carry an old method name.

Out:

- The `_by_name` component methods. Merging them into overloads changes behaviour, so it is part of the core #280 work.
- The methods #306 added that keep the `_project` suffix: `list_projects`, `get_project_record` and `list_project_records`. See "Deferred work".
- Every HTTP route function and operation id. They are named after HTTP operations, not Python methods.

## The renames

| Now | Becomes | Why |
|---|---|---|
| `Network.list_components_of_type(component_type)` | `Network.list_components(component_type)` | `_of_type` repeats the argument. The type stays required, because `net.components` already answers every component. |
| `NetworkModel.list_components_of_type` | `NetworkModel.list_components` | Keeps the two layers in step. |
| `Project.create_project` and `Project.get_project` (classmethods) | `Project.create` and `Project.get` | `_project` repeats the class. |
| `ProjectFactory.create_project` and `ProjectFactory.get_project` | `ProjectFactory.create` and `ProjectFactory.get` | The same reason, so the factory and the classmethods read alike. |
| `Network.get_current_network()` | `Network.load_current_network()` | It reads a whole network from storage. |

`list_components` keeps both of today's overloads. A string or `ComponentType` answers `list[ComponentModel]`, and a component class answers a list of that class, so `list_components(Bus)` is typed `list[Bus]`.

## What keeps its name

These names match a renamed method, and each must stay unchanged:

| Name | Where | Why it stays |
|---|---|---|
| The route functions `create_project` and `get_project` | `tz_ps_http/routes.py` | They are HTTP handlers. Their `operation_id` is set explicitly, so renaming a function would not change the contract, but the function name should still match its operation. |
| The route function `list_components` | `tz_ps_http/routes.py` | It already has the target name. |
| The operation ids `create_project`, `get_project` and `list_components` | `contracts/openapi/core-api.yaml` | The published contract does not change. |
| The test helper `create_project(client)` | `backend/tests/steps/api_client.py` | The helpers in that module are named after the HTTP operations they call. |
| `ProjectFactory.get_project_record`, `list_project_records` and `list_projects` | `tz_ps_composer/project.py` | Out of scope here. |

The functions in these rows are defined at module level and called without a dot. Each renamed method is defined in a class, and every caller reaches it through a dot. That difference is what lets the rename touch one set and not the other.

## Applying the rename

The rename is applied by substitution on dotted calls, not by a word-for-word replace:

- `.list_components_of_type` becomes `.list_components`;
- `.get_current_network` becomes `.load_current_network`;
- `.create_project(` becomes `.create(`;
- `.get_project(` becomes `.get(`, where the next character is not a letter, digit or underscore, so `.get_project_record` is untouched.

The method definitions in `project.py` are renamed only where they are indented, that is, inside a class. Mentions without a dot, in prose and docstrings, are renamed by hand.

Before the substitution runs, every dotted receiver is listed and checked. Each is a `Project`, a `ProjectFactory`, a `Network`, a `NetworkModel`, or a variable holding one of these. Strict mypy then fails on any call the substitution missed, across `src`, `tests`, `libs` and both notebooks.

A symbol-aware rename in an IDE was rejected, because it does not reach the notebooks or the Markdown, and each overloaded method would need a separate run.

## Merging with #306

#306, a design for "a Python API that answers objects by default", landed on `main` while this change was in review. Its ruling 11 says the `_project` suffix stays on `create_project`, `get_project` and `list_projects`, and that its own stack does not adopt these renames. Its ruling 5 replaces `Project.load_network` with `get_network`.

On 2026-09-28 the team decided to keep this change's renames, because #306 was written expecting them. The merge of `main` into this branch therefore:

- takes `main`'s side of the four conflicting files, then applies the renames again over the whole merged tree, including the calls `main` added with the old names;
- updates the Python method names in the #306 design document, and leaves its HTTP route names;
- keeps ruling 11's original text and adds a dated note that records the decision.

Ruling 5 removes the reason first given for `load_current_network`, which was that it read through `project.load_network`. The team kept the name, because the method still reads a whole network from storage.

## Tests

No test changes what it asserts, only the names it calls. A later commit also renames 17 test functions whose names carried `list_components_of_type`. At the first commit, the review compared the syntax trees of every changed Python file before and after, with the five names mapped, and found no other difference. That comparison also shows that the lines `ruff format` joined are layout only.

The checks are:

- the full backend suite passes;
- strict mypy passes on the source, the tests and both notebooks;
- the typing test `test_typed_component_access_typing.py` still types `list_components(Bus)` as `list[Bus]`;
- the contract conformance feature passes, `git diff main -- contracts/` is empty, and the three route functions keep their names;
- these searches print nothing outside ruling 11's note, which names the old methods on purpose:

  ```
  git grep -nwE 'list_components_of_type|get_current_network' -- backend docs
  git grep -nE '\.(create_project|get_project)([^A-Za-z0-9_]|$)' -- backend docs
  git grep -nE '^[[:space:]]+(def )?(create_project|get_project)[^A-Za-z0-9_]' -- backend/src 'backend/libs/*/src'
  ```

  The third search finds a definition or an alias, such as `create_project = create`, left inside a class. Strict mypy would not report an alias.

No permanent test checks that the old names are gone. mypy and the searches cover the change as it lands. A permanent test would fix seven strings in place and still not catch the next method that breaks the naming rule.

## Rejected alternatives

- **Keep deprecated aliases.** Aliases would let old callers keep working, but the old names would stay in the API that #280 is trying to shorten. Every caller is in this repository, so there is no external caller to protect.
- **Rename by a word-for-word replace across the repository.** The route functions and the test helper share the old names and must keep them.
- **Keep the `_project` suffix, as #306's ruling 11 first stated.** The team chose the renames. See "Merging with #306".
- **Test `list_components(Generator)` rather than `list_components(Bus)`.** The class overload is generic over the component class, so one class tests it. The existing typing test uses `Bus`.

## Deferred work

- **The remaining `_project` methods.** After this change, `ProjectFactory` offers `get` beside `get_project_record`, and `list_projects` beside `list_project_records`. `backend/CLAUDE.md` calls `get(name)` and `get_project_record(name)` a pair, which the names no longer show. A follow-up sub-issue of #280, drafted but not yet filed, proposes `get_record`, `list` and `list_records`, following `NetworkWarehouse.get_record` and `.list_records`.
- **Only `Network`'s overloads are type-checked.** `NetworkModel.list_components` has its own overloads, which no typing test covers. The rename leaves this as it was.
