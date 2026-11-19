# Component type display from the framework

`frontend-next` hard-codes how each PyPSA component type is drawn and listed: the glyphs in `features/networks/component-glyph.tsx` and the rows in `PYPSA_ROWS` (`features/networks/utils.ts`), behind a `framework === "pypsa"` check. This moves the glyph, the order and the default visibility into each framework's backend code and sends them on the component-type list, so the Overview's side panel lists any framework's types with no per-framework code.

## Decided by the owner (18 Nov 2026)

- **Glyph:** the framework names a glyph from a closed vocabulary in the contract; the frontend draws each one.
- **Colour:** stays in the frontend (`--color-type-*`), keyed on the glyph. The backend sends no colour.
- **Scope of this PR:** glyph, rank and visibility only. Roles (the Network card's nodes and branches, Installed capacity), Home's columns, weighting labels and a backend label are later follow-ups.
- **Landing:** one PR onto `main`.

## Backend

A hand-kept table per framework, beside its registry, as `default_fields.py` and `attribute_groups.py` already are (`docs/specs/2026-11-06-attribute-groups-design.md`): `tz_ps_pypsa/registry/type_display.py` and `tz_ps_calliope/registry/type_display.py`, each mapping a url token to its display. `ComponentType` (`tz_ps_models/component.py`) gains `display: ComponentTypeDisplay`; PyPSA's generated models project it (`make models`), Calliope builds it at runtime. A framework's `revision`, and so every `/frameworks/…` ETag, changes with it.

`ComponentTypeDisplay`:

| Field | Type | Meaning |
| --- | --- | --- |
| `glyph` | `TypeGlyph` | Which drawing the frontend shows. |
| `rank` | integer | Where the type sits in a list; ascending. |
| `visibility` | `TypeVisibility`: `always` \| `when_present` \| `on_expand` | Before Show all types, `always`: listed even at 0; `when_present`: listed when the network holds one; `on_expand`: not listed. Show all types lists every type, at 0 or not. |

`TypeGlyph`: `node`, `line`, `link`, `transformer`, `generator`, `load`, `storage_unit`, `store`, `carrier`, `constraint`, `shape`, `standard_type`, `shunt`, `process`, `technology`, `generic`.

### PyPSA

| Token | Glyph | Rank | Visibility |
| --- | --- | --- | --- |
| buses | node | 10 | always |
| lines | line | 20 | always |
| links | link | 30 | when_present |
| transformers | transformer | 40 | when_present |
| generators | generator | 50 | always |
| loads | load | 60 | always |
| storage_units | storage_unit | 70 | always |
| stores | store | 80 | when_present |
| carriers | carrier | 90 | on_expand |
| global_constraints | constraint | 100 | on_expand |
| shunt_impedances | shunt | 110 | on_expand |
| processes | process | 120 | on_expand |
| shapes | shape | 130 | on_expand |
| line_types | standard_type | 140 | on_expand |
| transformer_types | standard_type | 150 | on_expand |

The collapsed rows are the Overview's rows as they are today. The expanded tail now follows the ranks, rather than the order it had before (owner's choice).

### Calliope

| Token | Glyph | Rank | Visibility |
| --- | --- | --- | --- |
| nodes | node | 10 | always |
| techs | technology | 20 | always |
| tech_nodes | technology | 30 | always |
| globals | constraint | 40 | on_expand |

## Contract

`ComponentTypeSummary` and `ComponentTypeDescription` gain a required `display` (new `ComponentTypeDisplay` schema, `TypeGlyph` enum and `TypeVisibility` enum). The list stays in `url_token` order, as documented; a client sorts by `display.rank`. The conformance feature checks it; the SDK is regenerated.

## Frontend

- `componentRows` sorts by `display.rank` and filters by `display.visibility`; `PYPSA_ROWS` and the `framework === "pypsa"` check go. Show all types reveals `on_expand` types and `when_present` ones at 0.
- `component-glyph.tsx` draws by glyph key: the eight existing drawings under their glyph names, a drawing for each other glyph, and `generic`. `--color-type-*` tokens are renamed to glyph keys.
- Labels are unchanged (Lingui messages per token, with the token fallback).

## Test plan

| Behaviour | Test |
| --- | --- |
| Each framework serves its display on the list and the description, and the revision changes with it | backend framework and route tests |
| The contract and the app agree | the conformance feature |
| The side panel's rows, order and Show all types follow `display`, for PyPSA and for Calliope | Overview route tests with each framework's display |
| Each glyph key draws, and an unknown one draws `generic` | glyph test |

## Left to later follow-ups

The node, branch and capacity roles (Network card, Installed capacity), Home's count columns, weighting labels and order, and a backend display label.
