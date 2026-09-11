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


def _frame(columns: dict[str, list[Any]], index: pd.Index = SNAPS) -> pd.DataFrame:
    return pd.DataFrame(columns, index=index)


def _gen_group(
    rows: dict[str, dict[str, Any]],
    dynamic: dict[str, pd.DataFrame] | None = None,
    component_type: str = "Generator",
) -> SimpleNamespace:
    static = pd.DataFrame.from_dict(
        {
            name: {attr: overrides.get(attr, default) for attr, default in _GEN_DEFAULTS.items()}
            for name, overrides in rows.items()
        },
        orient="index",
    )
    defaults = pd.DataFrame({"default": _GEN_DEFAULTS})
    return SimpleNamespace(
        empty=bool(static.empty),
        name=component_type,
        defaults=defaults,
        static=static,
        dynamic=dynamic or {},
    )


def _network(groups: list[SimpleNamespace], snapshots: Any = SNAPS) -> SimpleNamespace:
    return SimpleNamespace(name="n", components=list(groups), snapshots=snapshots)


def _import(network: Any) -> Any:
    return PyPSAMethods.import_pypsa_network(network)


def _solar() -> ComponentKey:
    return ComponentKey("solar", "Generator")


def _solar_named(name: str) -> ComponentKey:
    return ComponentKey(name, "Generator")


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
        assert model.find_effective_value(_solar(), "p_max_pu") == (0.1, 0.2, 0.3)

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
        assert model.find_effective_value(_solar(), "p_max_pu") == (0.1, 0.2, 0.3)
        solar = model.find_component(_solar())
        assert solar is not None
        solar.remove_series("p_max_pu")
        assert model.find_effective_value(_solar(), "p_max_pu") == 0.5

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
        assert model.find_effective_value(_solar(), "p_max_pu") == (0.1, 0.2, 0.3)
        assert (
            model.find_effective_value(_solar(), "p") is None
        )  # the solved output was not attached

    def test_static_only_network_stores_no_parameters(self) -> None:
        model = _import(
            _network(
                [_gen_group({"solar": {"bus": "z1", "p_max_pu": 0.5}}, {"p_max_pu": _frame({})})]
            )
        )
        assert model.timesteps == ("s0", "s1", "s2")
        assert model.list_component_parameters(_solar()) == []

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
        assert model.find_component(key) is not None  # component still imported
        assert model.list_component_parameters(key) == []  # series not attached
        assert any("FutureThing" in record.getMessage() for record in caplog.records)

    def test_the_unknown_type_warning_names_the_registry_version(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Version skew is ordinary: the registry pin and the solver's pypsa pin are
        # bumped independently. Naming the version the registry was generated from is
        # what lets an operator tell skew from a genuine registry gap - without it the
        # warning names the framework, which is the same either way.
        from tz_ps_pypsa.registry import registry_version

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
            _import(network)

        reported = " ".join(record.getMessage() for record in caplog.records)
        assert "FutureThing" in reported
        assert registry_version() in reported

    def test_component_type_is_matched_case_insensitively(self) -> None:
        # a component type differing only in case resolves to the registry
        # capability, consistent with get_series_fields - not treated as unknown.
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
        assert model.find_effective_value(ComponentKey("solar", "generator"), "p_max_pu") == (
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
        assert model.find_component(_solar()) is not None
        assert model.list_component_parameters(_solar()) == []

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
        assert model.find_effective_value(_solar(), "p_max_pu") == ("NaN", "Infinity", 0.5)

    def test_reuses_the_materialised_components_not_a_fresh_iterable(self) -> None:
        group = _gen_group(
            {"solar": {"bus": "z1"}}, {"p_max_pu": _frame({"solar": [0.1, 0.2, 0.3]})}
        )
        # a one-shot iterator: only survives if import materialises the components once
        network = SimpleNamespace(name="n", snapshots=SNAPS, components=iter([group]))
        model = _import(network)
        assert model.find_effective_value(_solar(), "p_max_pu") == (0.1, 0.2, 0.3)


class TestSeriesTheRegistryDoesNotDeclare:
    """The dynamic twin of an undeclared static column. A series cannot travel in
    `unmapped`, which holds scalars, so it is attached as a parameter - the same way
    a declared series is. What must not happen is it vanishing.
    """

    def test_an_undeclared_series_is_carried(self) -> None:
        model = _import(
            _network(
                [
                    _gen_group(
                        {"solar": {"bus": "z1"}},
                        {"future_input": _frame({"solar": [0.1, 0.2, 0.3]})},
                    )
                ]
            )
        )

        assert model.find_effective_value(_solar(), "future_input") == (0.1, 0.2, 0.3)

    def test_a_declared_output_series_is_still_left_out(self) -> None:
        # `p` is declared and is an output, so it is excluded on purpose. Telling the
        # two apart is the whole job: carrying everything unrecognised would import
        # the solved values the projection deliberately drops.
        model = _import(
            _network(
                [
                    _gen_group(
                        {"solar": {"bus": "z1"}},
                        {"p": _frame({"solar": [10.0, 20.0, 30.0]})},
                    )
                ]
            )
        )

        assert model.find_effective_value(_solar(), "p") is None

    def test_a_multi_port_series_the_type_cannot_name_is_carried(self) -> None:
        # A port attribute is series-capable exactly when its base is, which no fixed
        # set can express - the component answers it, not the type.
        link = _gen_group(
            {"l0": {"bus": "z1"}},
            {"efficiency2": _frame({"l0": [0.9, 0.9, 0.9]})},
            component_type="Link",
        )
        model = _import(_network([link]))

        assert model.find_effective_value(ComponentKey("l0", "Link"), "efficiency2") == (
            0.9,
            0.9,
            0.9,
        )


class TestSeriesThatMustNotBeCarried:
    """Carrying an undeclared series must not become a way in for the two things the
    projection deliberately keeps out, nor a way to fail the whole file.
    """

    def test_an_expanded_multi_port_output_is_left_out(self) -> None:
        # `p2` is a solved flow on a three-port link. `parameter_types` cannot name it,
        # so asking that alone made it look like a column somebody added, and a solved
        # value was imported as an input.
        network = _network(
            [
                _gen_group(
                    {"l0": {"bus": "z1"}},
                    {"p2": _frame({"l0": [-1.0, -2.0, -3.0]})},
                    component_type="Link",
                )
            ]
        )
        model = _import(network)

        assert model.find_effective_value(ComponentKey("l0", "Link"), "p2") is None

    def test_a_text_series_does_not_fail_the_import(self) -> None:
        # A parameter holds numbers. A column of text is not one, and refusing it must
        # cost that column rather than the file.
        network = _network(
            [
                _gen_group(
                    {"solar": {"bus": "z1"}},
                    {"status_text": _frame({"solar": ["on", "off", "on"]})},
                )
            ]
        )
        model = _import(network)

        assert model.find_component(_solar()) is not None
        assert model.find_effective_value(_solar(), "status_text") is None

    def test_a_text_series_is_warned_about(self, caplog: pytest.LogCaptureFixture) -> None:
        network = _network(
            [
                _gen_group(
                    {"solar": {"bus": "z1"}},
                    {"status_text": _frame({"solar": ["on", "off", "on"]})},
                )
            ]
        )
        with caplog.at_level("WARNING"):
            _import(network)

        assert any("status_text" in r.getMessage() for r in caplog.records)

    def test_a_boolean_series_is_not_quietly_turned_into_numbers(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # A parameter coerces True to 1.0, so carrying one would change what the file
        # said without telling anyone. Refused and reported instead.
        network = _network(
            [
                _gen_group(
                    {"solar": {"bus": "z1"}},
                    {"available": _frame({"solar": [True, False, True]})},
                )
            ]
        )
        with caplog.at_level("WARNING"):
            model = _import(network)

        assert model.find_effective_value(_solar(), "available") is None
        assert any("available" in r.getMessage() for r in caplog.records)


class TestOneBadColumnCostsOnlyItself:
    """A dynamic frame holds one column per component, so a value one component
    cannot carry says nothing about the others. Judging the frame as a whole made
    one component's text series discard every other component's numbers.
    """

    @staticmethod
    def _mixed() -> Any:
        return _network(
            [
                _gen_group(
                    {"good": {"bus": "z1"}, "bad": {"bus": "z1"}},
                    {"future_input": _frame({"good": [0.1, 0.2, 0.3], "bad": ["on", "off", "on"]})},
                )
            ]
        )

    def test_the_component_with_numbers_keeps_its_series(self) -> None:
        model = _import(self._mixed())

        assert model.find_effective_value(ComponentKey("good", "Generator"), "future_input") == (
            0.1,
            0.2,
            0.3,
        )

    def test_the_component_with_text_does_not_get_one(self) -> None:
        model = _import(self._mixed())

        assert model.find_effective_value(ComponentKey("bad", "Generator"), "future_input") is None

    def test_the_warning_names_the_component_that_was_skipped(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level("WARNING"):
            _import(self._mixed())

        warnings = [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
        assert any("bad" in message and "future_input" in message for message in warnings)
        assert not any("'good'" in message for message in warnings)


class TestSeriesForARowThatWasSkipped:
    """The static pass skips a row with no name, so the dynamic pass must expect the
    component to be absent. Raising instead put back the whole-file failure that
    skipping the row was meant to remove.
    """

    @staticmethod
    def _with_an_unnamed_row() -> Any:
        group = _gen_group(
            {"g0": {"bus": "z1"}, "": {"bus": "z1"}},
            {"p_max_pu": _frame({"g0": [0.1, 0.2, 0.3], "": [0.4, 0.5, 0.6]})},
        )
        return _network([group])

    def test_the_import_still_succeeds(self) -> None:
        model = _import(self._with_an_unnamed_row())

        assert {c.name for c in model.components} == {"g0"}

    def test_the_named_component_keeps_its_series(self) -> None:
        model = _import(self._with_an_unnamed_row())

        assert model.find_effective_value(_solar_named("g0"), "p_max_pu") == (0.1, 0.2, 0.3)

    def test_a_series_naming_a_component_that_never_existed_is_still_an_error(self) -> None:
        # The guard exists to catch a frame naming a component the file does not hold.
        # Only a row skipped on the way in is expected to be missing.
        network = _network(
            [_gen_group({"g0": {"bus": "z1"}}, {"p_max_pu": _frame({"ghost": [0.1, 0.2, 0.3]})})]
        )
        with pytest.raises(ValueError, match="no component"):
            _import(network)
