"""Member tests for the PyPSA dynamic (per-timestep) import pass.

Pypsa-free: a duck-typed stand-in network whose component groups carry real
pandas ``dynamic`` DataFrames, so the import rules are exercised without pypsa.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pandas as pd
import pytest
from tz_ps_models import ComponentKey
from tz_ps_pypsa.statics import PyPSAMethods

SNAPS = pd.Index(["s0", "s1", "s2"])

_GEN_DEFAULTS = {"bus": "", "p_nom": 0.0, "p_max_pu": 1.0, "marginal_cost": 0.0}
# bus2 and efficiency2 are not registry rows: PyPSA expands them onto the frame
# per network instance, which is what a multi-port import has to survive.
_LINK_DEFAULTS = {"bus0": "", "bus1": "", "bus2": "", "efficiency": 1.0, "efficiency2": 1.0}


def _frame(columns: dict[str, list[Any]], index: pd.Index = SNAPS) -> pd.DataFrame:
    return pd.DataFrame(columns, index=index)


def _group(
    component_type: str,
    field_defaults: dict[str, Any],
    rows: dict[str, dict[str, Any]],
    dynamic: dict[str, pd.DataFrame] | None,
) -> SimpleNamespace:
    static = pd.DataFrame.from_dict(
        {
            name: {attr: overrides.get(attr, default) for attr, default in field_defaults.items()}
            for name, overrides in rows.items()
        },
        orient="index",
    )
    return SimpleNamespace(
        empty=bool(static.empty),
        name=component_type,
        defaults=pd.DataFrame({"default": field_defaults}),
        static=static,
        dynamic=dynamic or {},
    )


def _gen_group(
    rows: dict[str, dict[str, Any]],
    dynamic: dict[str, pd.DataFrame] | None = None,
    component_type: str = "Generator",
) -> SimpleNamespace:
    return _group(component_type, _GEN_DEFAULTS, rows, dynamic)


def _link_group(dynamic: dict[str, pd.DataFrame]) -> SimpleNamespace:
    rows = {"electrolyser": {"bus0": "elec", "bus1": "h2", "bus2": "heat"}}
    return _group("Link", _LINK_DEFAULTS, rows, dynamic)


def _network(groups: list[SimpleNamespace], snapshots: Any = SNAPS) -> SimpleNamespace:
    return SimpleNamespace(name="n", components=list(groups), snapshots=snapshots)


def _import(network: Any) -> Any:
    return PyPSAMethods.import_pypsa_network(network)


def _solar() -> ComponentKey:
    return ComponentKey("solar", "Generator")


def _electrolyser() -> ComponentKey:
    return ComponentKey("electrolyser", "Link")


class TestImportDynamics:
    def test_imports_a_populated_per_timestep_series(self) -> None:
        model = _import(
            _network(
                [
                    _gen_group(
                        {"solar": {"bus": "z1"}}, {"p_max_pu": _frame({"solar": [0.1, 0.2, 0.3]})}
                    )
                ]
            )
        )
        assert model.timesteps == ("s0", "s1", "s2")
        assert model.effective_value(_solar(), "p_max_pu") == (0.1, 0.2, 0.3)

    def test_dynamic_series_overrides_the_static_scalar(self) -> None:
        model = _import(
            _network(
                [
                    _gen_group(
                        {"solar": {"bus": "z1", "p_max_pu": 0.5}},
                        {"p_max_pu": _frame({"solar": [0.1, 0.2, 0.3]})},
                    )
                ]
            )
        )
        # The series wins; the displaced static is remembered and revealed again
        # when the series is removed.
        assert model.effective_value(_solar(), "p_max_pu") == (0.1, 0.2, 0.3)
        solar = model.get(_solar())
        assert solar is not None
        solar.remove_series("p_max_pu")
        assert model.effective_value(_solar(), "p_max_pu") == 0.5

    def test_output_attributes_are_excluded_even_when_populated(self) -> None:
        model = _import(
            _network(
                [
                    _gen_group(
                        {"solar": {"bus": "z1"}},
                        {
                            "p_max_pu": _frame({"solar": [0.1, 0.2, 0.3]}),
                            "p": _frame({"solar": [10.0, 20.0, 30.0]}),  # output series
                        },
                    )
                ]
            )
        )
        assert model.effective_value(_solar(), "p_max_pu") == (0.1, 0.2, 0.3)
        assert model.effective_value(_solar(), "p") is None  # the solved output was not attached

    def test_a_series_on_an_expanded_port_attribute_is_imported(self) -> None:
        # PyPSA stores a time-varying efficiency2 in links_t, and the write path
        # accepts one. Resolving capability from a fixed set of registry
        # attributes dropped it here, silently, on the way back in.
        model = _import(
            _network([_link_group({"efficiency2": _frame({"electrolyser": [0.2, 0.3, 0.4]})})])
        )

        assert model.effective_value(_electrolyser(), "efficiency2") == (0.2, 0.3, 0.4)

    def test_a_series_on_a_port_attribute_whose_base_takes_none_is_skipped(self) -> None:
        # bus1 is a name, so bus2 is a name. Extending capability to the family
        # must not extend it to families whose base never had it.
        model = _import(
            _network([_link_group({"bus2": _frame({"electrolyser": ["a", "b", "c"]})})])
        )

        assert model.parameters_for(_electrolyser()) == []
        electrolyser = model.get(_electrolyser())
        assert electrolyser is not None
        assert electrolyser.to_wire()["bus2"] == "heat"  # the static port survived untouched

    def test_a_series_on_an_expanded_output_attribute_is_skipped(self) -> None:
        # p2 expands p1, a solved output, and is skipped exactly as p0 and p1 are.
        model = _import(
            _network([_link_group({"p2": _frame({"electrolyser": [10.0, 20.0, 30.0]})})])
        )

        assert model.effective_value(_electrolyser(), "p2") is None

    def test_static_only_network_stores_no_parameters(self) -> None:
        model = _import(
            _network(
                [_gen_group({"solar": {"bus": "z1", "p_max_pu": 0.5}}, {"p_max_pu": _frame({})})]
            )
        )
        assert model.timesteps == ("s0", "s1", "s2")
        assert model.parameters_for(_solar()) == []

    @pytest.mark.parametrize(
        "index",
        [
            pd.Index(["x", "y", "z"]),  # same length, different labels
            pd.Index(["s2", "s1", "s0"]),  # same labels, different order
            pd.Index(["s0", "s1"]),  # missing timesteps
            pd.Index(["s0", "s1", "s2", "s3"]),  # additional timesteps
        ],
    )
    def test_misaligned_dynamic_data_is_rejected(self, index: pd.Index) -> None:
        network = _network(
            [
                _gen_group(
                    {"solar": {"bus": "z1"}},
                    {"p_max_pu": _frame({"solar": [0.1] * len(index)}, index=index)},
                )
            ]
        )
        with pytest.raises(ValueError, match="misaligned"):
            _import(network)

    def test_a_dynamic_column_for_an_unknown_component_is_rejected(self) -> None:
        network = _network(
            [_gen_group({"solar": {"bus": "z1"}}, {"p_max_pu": _frame({"ghost": [0.1, 0.2, 0.3]})})]
        )
        with pytest.raises(ValueError, match="no component"):
            _import(network)

    def test_unknown_component_type_with_a_series_warns_rather_than_dropping_silently(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # A type the registry doesn't know (e.g. runtime PyPSA newer than the
        # pinned registry) imports its statics as a generic component, but its
        # series can't be attached (no capability metadata) - warn, don't drop
        # silently.
        network = _network(
            [
                _gen_group(
                    {"widget": {"bus": "z1"}},
                    {"p_max_pu": _frame({"widget": [0.1, 0.2, 0.3]})},
                    component_type="FutureThing",
                )
            ]
        )
        with caplog.at_level("WARNING"):
            model = _import(network)
        key = ComponentKey("widget", "FutureThing")
        assert model.get(key) is not None  # component still imported
        assert model.parameters_for(key) == []  # series not attached
        assert any("FutureThing" in record.getMessage() for record in caplog.records)

    def test_component_type_is_matched_case_insensitively(self) -> None:
        # a component type differing only in case resolves to the registry
        # capability, consistent with resolve_series_fields - not treated as unknown.
        network = _network(
            [
                _gen_group(
                    {"solar": {"bus": "z1"}},
                    {"p_max_pu": _frame({"solar": [0.1, 0.2, 0.3]})},
                    component_type="generator",
                )
            ]
        )
        model = _import(network)
        assert model.effective_value(ComponentKey("solar", "generator"), "p_max_pu") == (
            0.1,
            0.2,
            0.3,
        )

    def test_multiindex_timesteps_are_rejected(self) -> None:
        multi = pd.MultiIndex.from_tuples([(2030, "s0"), (2030, "s1")])
        network = _network([_gen_group({"solar": {"bus": "z1"}})], snapshots=multi)
        with pytest.raises(ValueError, match="MultiIndex"):
            _import(network)

    def test_default_now_timestep_is_imported_verbatim(self) -> None:
        model = _import(
            _network([_gen_group({"solar": {"bus": "z1"}})], snapshots=pd.Index(["now"]))
        )
        assert model.timesteps == ("now",)

    def test_a_network_without_timesteps_imports_statics_but_no_series(self) -> None:
        # An object exposing no `snapshots` models no time dimension: the static
        # components still import, but the dynamics pass is a no-op.
        group = _gen_group(
            {"solar": {"bus": "z1"}}, {"p_max_pu": _frame({"solar": [0.1, 0.2, 0.3]})}
        )
        network = SimpleNamespace(name="n", components=[group])  # no `snapshots` attribute
        model = _import(network)
        assert model.timesteps == ()
        assert model.get(_solar()) is not None
        assert model.parameters_for(_solar()) == []

    def test_non_finite_series_values_become_sentinel_strings(self) -> None:
        model = _import(
            _network(
                [
                    _gen_group(
                        {"solar": {"bus": "z1"}},
                        {"p_max_pu": _frame({"solar": [float("nan"), float("inf"), 0.5]})},
                    )
                ]
            )
        )
        assert model.effective_value(_solar(), "p_max_pu") == ("NaN", "Infinity", 0.5)

    def test_reuses_the_materialised_components_not_a_fresh_iterable(self) -> None:
        group = _gen_group(
            {"solar": {"bus": "z1"}}, {"p_max_pu": _frame({"solar": [0.1, 0.2, 0.3]})}
        )
        # a one-shot iterator: only survives if import materialises the components once
        network = SimpleNamespace(name="n", snapshots=SNAPS, components=iter([group]))
        model = _import(network)
        assert model.effective_value(_solar(), "p_max_pu") == (0.1, 0.2, 0.3)
