# Type expanded ports on the generated Link and Process models

Date: 2026-09-29

Part of #280, which makes `tz_ps_composer` straightforward to use from a notebook. Issue #310, in part: the expanded ports and the `ValueKind` export. The curve fields in #310 wait for `CurvePoints`, which the `ComponentHandle` work in #280 adds, so #310 stays open for them.

## Summary

Strict mypy accepts a Link or Process with expanded ports, such as `bus2` and `efficiency2`, with no suppression:

```python
Link(name="l3", bus0="a", bus1="b", bus2="c", efficiency2=[0.9, 0.9, 0.9])
```

The model generator writes a constructor signature into the two generated classes that have expanded ports. The signature exists only for the type checker, inside `if TYPE_CHECKING:`. It names every declared field with the annotation the field already has, then accepts any other keyword. Python never runs it, so nothing changes when a model is built, validated or stored.

`from tz_ps_models import ValueKind` works.

Only `link.py` and `process.py` change among the generated models. The registry, the stored data, the HTTP API and the OpenAPI contract do not change.

## Why

A multi-port Link fails strict mypy today:

```python
Link(name="l3", bus0="a", bus1="b", bus2="c", efficiency2=[0.9, 0.9, 0.9])
# error: Unexpected keyword argument "bus2" for "Link"  [call-arg]
```

pydantic declares its models through `dataclass_transform`, so mypy builds each model's constructor from its declared fields. `bus2` is not a declared field, so mypy refuses it. At run time the model accepts it, because Link sets `extra="allow"` and a generated validator checks each expanded port.

A notebook that builds a multi-port Link therefore needs `# type: ignore[call-arg]`. The repository's own tests carry 17 of these suppressions.

## Scope

In:

- a constructor signature, for the type checker only, on every generated model whose registry entry has `port_expansion`, which today is Link and Process;
- `ValueKind` exported from `tz_ps_models`;
- a pytest test that fails when the committed models differ from what the generator produces;
- removal of the suppressions that mypy then reports as unused.

Out:

- curve fields typed with `CurvePoints`, which waits for the `ComponentHandle` work;
- any change to how a model validates its ports at run time;
- any change to CI workflows or to the mypy configuration.

## What exists

| Fact | Where |
|---|---|
| Ports are unbounded: `bus2`, `bus3` and upwards, with gaps allowed. An empty string means a port that is not connected. | the multi-port support added in #28; `pypsa.gen.json`, the `port_expansion` entries |
| Only Link and Process have `port_expansion` in the registry. | `backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/registry/pypsa.gen.json` |
| Link and Process set `extra="allow"`. A generated validator checks each extra attribute against the port pattern and against the type of its base attribute, so `bus2` is checked as `bus1` is. | `tz_ps_pypsa/models/link.py`, `process.py` |
| At run time, `p2` and a misspelt name such as `p_nomm` are refused with `extra_forbidden`, and `bus2=None` is refused with `port_attribute_type`. | the generated port validator |
| The generator builds each field's annotation in `_field_lines`, and the port validator in `_port_expansion_lines`. | `backend/ci_scripts/generate_pydantic_models.py` |
| Every generated model inherits `unmapped: dict[str, MetadataValue]` from `ComponentModel`. The registry does not describe it. | `tz_ps_models/component.py` |
| mypy runs with `strict = true` and no plugins, so it reports every `# type: ignore` that suppresses nothing. | `backend/pyproject.toml`, `[tool.mypy]` |
| `make models-check` compares the committed models with the generator's output. No CI workflow and no hook runs it. | `backend/Makefile` |
| `ValueKind` is defined in `tz_ps_models.parameter`. The package root exports `ValueKindError` and `ValueType` but not `ValueKind`, and it never has. | `tz_ps_models/__init__.py` |

## The generated signature

The generator adds this to Link, shown shortened, after the last field:

```python
class Link(ComponentModel):
    ...
    cyclic_delay: bool | None = Field(...)

    if TYPE_CHECKING:

        def __init__(
            self,
            *,
            name: str,
            component_type: Literal["Link"] = ...,
            bus0: str,
            bus1: str,
            type: str | None = ...,
            carrier: str | None = ...,
            efficiency: float | Sequence[ExtendedFloat] | Mapping[float, float] | None = ...,
            ...  # one parameter per remaining field, in declaration order
            cyclic_delay: bool | None = ...,
            unmapped: dict[str, MetadataValue] = ...,
            **kwargs: Any,
        ) -> None: ...
```

The rules:

- There is one keyword-only parameter per field, in the order the class declares its fields.
- A required field has no default. Every other parameter takes `= ...`, because mypy needs to know only that a default exists.
- `**kwargs: Any` accepts every expanded port, however high its number.
- The block sits inside `if TYPE_CHECKING:`. A real `__init__` would make pydantic treat the class as having a custom constructor, which changes how it builds instances.

### Each parameter has the same annotation as its field

A new function, `_field_annotation`, returns a field's annotation. `_field_lines` and the new `_init_stub_lines` both call it. A field and its parameter therefore print the same annotation, and cannot differ.

### Inherited fields

`unmapped` comes from `ComponentModel`, not from the registry, so the generator takes its annotation from a fixed map:

```python
_INHERITED_FIELD_ANNOTATIONS: dict[str, str] = {"unmapped": "dict[str, MetadataValue]"}
```

At generation time the generator compares the parameters the stub emits with `ComponentModel.model_fields`, in both directions. Generation fails with `ValueError` when:

- `ComponentModel` has a field the stub does not name, for example a new base field, or `name` on a type with no `name` input. Without this check the field would fall into `**kwargs: Any` and lose its type, with no error anywhere.
- the map names a field `ComponentModel` does not declare. The stub would then accept a keyword that pydantic refuses.

The generated module imports `MetadataValue` from `tz_ps_models.values`, because the package root does not export it.

### What mypy accepts and refuses

| Line | mypy today | mypy after | At run time, unchanged |
|---|---|---|---|
| `Link(..., bus2="c", efficiency2=[0.9, 0.9, 0.9])` | refused | accepted | accepted |
| `Process(..., bus10="d")` | refused | accepted | accepted |
| `Link(bus0=1, ...)` | refused | refused | refused |
| `Link(...)` without `bus1` | refused | refused | refused |
| `Link(..., unmapped=5)` | refused | refused | refused |
| `Bus(..., bus2="c")` | refused | refused | refused, `Bus` has no ports |
| `Link(..., p2=1.0)` | refused | **accepted** | refused |
| `Link(..., p_nomm=5.0)` | refused | **accepted** | refused |
| `Link(..., bus2=None)` | refused | **accepted** | refused |

The last three rows are the cost of an unbounded signature. `**kwargs: Any` cannot tell a port from a misspelt name, so on Link and Process the error for `p2`, `p_nomm` and `bus2=None` moves from type-checking to run time. The run-time error names the attribute. Every other model still refuses an undeclared keyword under mypy.

## `ValueKind`

`tz_ps_models/__init__.py` adds `ValueKind` to its import from `parameter` and to `__all__`, beside `ValueType`. Existing imports from `tz_ps_models.parameter` stay as they are.

## Suppressions

The 17 `call-arg` suppressions on multi-port constructions in `test_multiport.py` and `test_pydantic_models.py` are removed. mypy reported each one as unused after regeneration.

Five `arg-type` suppressions on `**` splats stay, four in `test_multiport.py` and one in `backend/tests/steps/multi_port_components.py`. Each splat's values are typed `str` or `object`, which still conflicts with a typed parameter such as `efficiency`.

The module docstring of `test_multiport.py` and a comment in `multi_port_components.py` said that a port is invisible to the type checker. The docstring no longer says it, and the comment is removed.

## Tests

The typing tests follow the pattern of `backend/tests/test_typed_component_access_typing.py`: each line is an assertion.

- A line with no `# type: ignore` asserts that mypy accepts it.
- A line with `# type: ignore[code]` asserts that mypy refuses it with that code. Strict mypy reports the suppression as unused if the refusal stops.

The `backend-mypy` hook checks these lines in `make lint` and in the `lint.yml` workflow. pytest runs the same lines to check their run-time behaviour, so the typing tests add almost nothing to test time.

The tests check that:

- a three-port Link and a three-port Process type-check and hold their ports;
- a multi-port Link added to a network keeps its class, whether added as a model or by type name;
- ports with gaps, high numbers and empty strings type-check and behave as today;
- a port with the wrong type is refused at run time, with one error at the port's own location, and `bus2=None` is still refused;
- `p2` and `p_nomm` type-check but are refused at run time;
- a declared field with the wrong type, a missing required field and a bad `unmapped` are still refused by mypy, and so is a port on `Bus`;
- Link and Process keep pydantic's own `__init__` at run time;
- `from tz_ps_models import ValueKind` works;
- the committed models match the generator's output, in a new test in `backend/tests/test_generate_pydantic_models.py`;
- generation fails when `ComponentModel` has a field the stub does not name, and when the map names a field `ComponentModel` does not declare;
- mypy still refuses a `component_type` that names another class;
- the existing multi-port tests pass with no change to what they assert.

The model drift test is the same kind as the OpenAPI drift test in `backend/tests/test_generate_openapi_components.py`. CI's test job installs the `dev` dependency group, which includes ruff, so the generator's check can format its output inside pytest.

## Decisions

| Decision | Choice | Reason |
|---|---|---|
| How does mypy accept an expanded port? | A generated `__init__` signature inside `if TYPE_CHECKING:`, naming every declared field, then `**kwargs: Any`. | It is the only mechanism tried that accepts ports with no upper limit, keeps declared fields type-checked, and changes no other model. |
| Is it acceptable that mypy stops refusing `p2` and a misspelt name on Link and Process? | Yes. | Pydantic still refuses both at run time, with an error that names the attribute. |
| Is `bus2=None` accepted? | No, as today. | An empty string already means a port that is not connected. |
| Where does each parameter's annotation come from? | The same function that prints the field's annotation. | A field and its parameter cannot differ. |
| Where does an inherited field's annotation come from? | A fixed map, checked against `ComponentModel` at generation time in both directions. | A base field the stub misses, or a map entry for a field that does not exist, fails generation instead of changing the type check without an error. |
| How is model drift caught? | A pytest test that runs the generator's check. | The ordinary test job runs it, with no workflow change. |
| How are the typing tests run? | By the mypy hook, with each line as an assertion. | Running mypy inside pytest takes seconds per call and needs a second configuration. |
| Which suppressions are deleted? | Those mypy reports as unused, and no others. | A splat line that mypy still refuses would fail lint if its suppression were deleted. |

## Rejected alternatives

- **Declare ports as fields up to a fixed number.** Ports are unbounded, so any number is wrong for some network. Real fields would also change `model_fields`, the port error type and whether `None` is accepted.
- **A real `__init__` that calls `super().__init__`.** It type-checks the same way, but pydantic then treats the class as having a custom constructor.
- **Enable the pydantic mypy plugin.** Its settings apply to every model. With `init_typed` alone, every model accepts misspelt keywords. With `init_forbid_extra` as well, Link and Process refuse `bus2` again.
- **A `TypedDict` passed to `**kwargs` through `Unpack`.** A `TypedDict` has a fixed set of keys, so it has the same limit as declared fields.
- **A separate `.pyi` stub file or a `Protocol`.** A `.pyi` file type-checks the same way, but doubles the generated files and has no precedent in the repository. A `Protocol` cannot supply a class's constructor.
- **A shared base class with `__init__(self, **kwargs: Any)`.** Every field would lose its type.
- **Add `make models-check` to the CI workflow.** It duplicates the pytest test.
- **Print each field's real default in the signature.** mypy needs only to know that a default exists, and `unmapped` has a default factory that means nothing in a signature that never runs.
- **Export `MetadataValue` from the package root.** It would widen the public API only to shorten an import in two generated files.

## Deferred work

- **Curve fields typed with `CurvePoints`.** A curve field given string keys still needs `# type: ignore[dict-item]`. This needs `CurvePoints` from the `ComponentHandle` work in #280, and #310 stays open for it.
- **Move existing `ValueKind` imports to the package root.** Consumers import it from `tz_ps_models.parameter`, which still works. Moving them is a separate change.
