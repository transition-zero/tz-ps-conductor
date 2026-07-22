"""Tests for the tz_ps_pypsa static components"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pandas as pd
from tz_ps_dw_models import Framework, NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.models import Bus
from tz_ps_pypsa.statics import classify_types

# Real PyPSA v1.2.4 standard type names, named once so a version rename is a
# single-line change rather than a hunt across every fixture and assertion.
STD_LINE = "NAYY 4x50 SE"
STD_LINE_ALT = "149-AL1/24-ST1A 10.0"
STD_TRAFO = "25 MVA 110/20 kV"


def _mock_components(
    component_type: str,
    defaults: dict[str, Any],
    rows: dict[str, dict[str, Any]],
    status: dict[str, str] | None = None,
) -> SimpleNamespace:
    """Build a duck-typed stand-in for a pypsa.Components table, without depending
    on pypsa itself: `defaults` is the registry-default value per attribute, and
    `rows` gives the per-component overrides (missing attributes fall back to
    their default, mirroring how pypsa.Network.add() fills in the static table).
    `status` optionally mirrors the registry's per-attribute "status" column
    (e.g. "Input" vs "Output"), used to exercise the Output-filtering in
    _read_component_defaults."""
    defaults_data: dict[str, Any] = {"default": defaults}
    if status is not None:
        defaults_data["status"] = status
    defaults_df = pd.DataFrame(defaults_data)
    static_df = pd.DataFrame.from_dict(
        {
            name: {attr: overrides.get(attr, default) for attr, default in defaults.items()}
            for name, overrides in rows.items()
        },
        orient="index",
    )
    return SimpleNamespace(empty=False, name=component_type, defaults=defaults_df, static=static_df)


def _mock_example_1_network() -> SimpleNamespace:
    """A pypsa-free stand-in for the network built by pypsa_example_1 in
    test_import_pypsa.py: two buses, two loads, two generators, one line."""
    buses = _mock_components(
        "Bus",
        defaults={"v_nom": 1.0, "x": 0.0, "y": 0.0, "carrier": "AC"},
        rows={"zone_1": {}, "zone_2": {}},
    )
    loads = _mock_components(
        "Load",
        defaults={"bus": "", "p_set": 0.0, "q_set": 0.0},
        rows={
            "load_1": {"bus": "zone_1", "p_set": 500.0},
            "load_2": {"bus": "zone_2", "p_set": 1500.0},
        },
    )
    generators = _mock_components(
        "Generator",
        defaults={"bus": "", "p_nom": 0.0, "marginal_cost": 0.0, "marginal_cost_quadratic": 0.0},
        rows={
            "gen_1": {
                "bus": "zone_1",
                "p_nom": 2000.0,
                "marginal_cost": 10.0,
                "marginal_cost_quadratic": 0.005,
            },
            "gen_2": {
                "bus": "zone_2",
                "p_nom": 2000.0,
                "marginal_cost": 13.0,
                "marginal_cost_quadratic": 0.01,
            },
        },
    )
    lines = _mock_components(
        "Line",
        defaults={"bus0": "", "bus1": "", "x": 0.0, "s_nom": 0.0},
        rows={"line_1": {"bus0": "zone_1", "bus1": "zone_2", "x": 0.01, "s_nom": 400.0}},
    )
    return SimpleNamespace(name="Mock Example 1", components=[buses, loads, generators, lines])


STANDARD = pd.DataFrame({"r_per_length": {STD_LINE: 0.642, STD_LINE_ALT: 0.306}})


class TestClassifyTypes:
    """Unit tests for the pure classify_types decision (issue #66 Examples)."""

    def test_user_defined_and_referenced_is_stored(self) -> None:
        instance = pd.DataFrame({"r_per_length": {"my_hvdc_type": 0.01}})
        keep = classify_types(instance, STANDARD, referenced_names={"my_hvdc_type"})
        assert keep == {"my_hvdc_type"}

    def test_user_defined_but_unreferenced_is_stored(self) -> None:
        instance = pd.DataFrame({"r_per_length": {"my_unused_type": 0.05}})
        assert classify_types(instance, STANDARD, set()) == {"my_unused_type"}

    def test_standard_type_referenced_is_stored(self) -> None:
        instance = STANDARD.copy()
        keep = classify_types(instance, STANDARD, referenced_names={STD_LINE})
        assert STD_LINE in keep

    def test_edited_standard_type_is_stored_even_if_unreferenced(self) -> None:
        instance = STANDARD.copy()
        instance.loc[STD_LINE, "r_per_length"] = 999.0
        assert classify_types(instance, STANDARD, set()) == {STD_LINE}

    def test_unchanged_standard_type_is_not_stored(self) -> None:
        instance = STANDARD.copy()
        assert classify_types(instance, STANDARD, set()) == set()

    def test_nan_column_is_not_treated_as_an_edit(self) -> None:
        """A standard NaN column, matched by a NaN in the instance, is not an edit.

        Both rows share the same name and a NaN c_per_length, so the only thing
        under test is NaN-vs-NaN equality: a plain != would call this an edit and
        wrongly keep it, which is exactly what _scalars_equal must prevent.
        """
        standard = pd.DataFrame({"c_per_length": {"T": float("nan")}})
        instance = pd.DataFrame({"c_per_length": {"T": float("nan")}})
        assert classify_types(instance, standard, set()) == set()

    def test_edit_in_instance_only_column_is_detected(self) -> None:
        """A column present on the instance but not the standard reference is a
        user customisation: a non-null value there means the type is edited and
        must be kept, even though every shared column matches the standard."""
        standard = pd.DataFrame({"r_per_length": {"T": 0.5}})
        instance = pd.DataFrame({"r_per_length": {"T": 0.5}, "custom": {"T": 9.9}})
        assert classify_types(instance, standard, set()) == {"T"}

    def test_standard_only_column_is_not_a_phantom_edit(self) -> None:
        """A column the standard has but the instance lacks entirely is a schema
        difference, not a per-row edit: a pristine unreferenced standard type
        must still be dropped, not retained as if edited."""
        standard = pd.DataFrame({"r_per_length": {"T": 0.5}, "references": {"T": "ref"}})
        instance = pd.DataFrame({"r_per_length": {"T": 0.5}})
        assert classify_types(instance, standard, set()) == set()


class TestFrameworkName:
    def test_check_framework_name(self) -> None:
        assert FRAMEWORK_NAME == "PyPSA"


class TestFrameworkRegistration:
    def test_check_framework_registration(self) -> None:
        framework = Framework.get(FRAMEWORK_NAME)
        assert framework is not None

    def test_framework_builder(self) -> None:
        metadata = {"name": "zone_1", "component_type": "Bus", "x": 100, "y": 200}
        framework = Framework.get(FRAMEWORK_NAME)
        bus = framework.make_component(metadata)
        assert bus is not None
        assert isinstance(bus, Bus)
        assert bus.x == 100
        assert bus.y == 200


class TestFrameworkImportNetwork:
    def test_import_network_reads_mock_example_1(self) -> None:
        mock_network = _mock_example_1_network()
        framework = Framework.get(FRAMEWORK_NAME)

        network = framework.import_network(mock_network)

        assert isinstance(network, NetworkModel)
        assert network.name == mock_network.name
        assert len(network.components) == 7

        buses = network.of_type("Bus")
        assert len(buses) == 2
        assert buses[0].name == "zone_1"
        assert buses[0].metadata == {}
        assert buses[1].name == "zone_2"
        assert buses[1].metadata == {}

        loads = network.of_type("Load")
        assert len(loads) == 2
        assert loads[0].name == "load_1"
        assert loads[0].metadata == {"bus": "zone_1", "p_set": 500}
        assert loads[1].name == "load_2"
        assert loads[1].metadata == {"bus": "zone_2", "p_set": 1500}

        generators = network.of_type("Generator")
        assert len(generators) == 2
        assert generators[0].name == "gen_1"
        assert generators[0].metadata == {
            "bus": "zone_1",
            "p_nom": 2000,
            "marginal_cost": 10,
            "marginal_cost_quadratic": 0.005,
        }
        assert generators[1].name == "gen_2"
        assert generators[1].metadata == {
            "bus": "zone_2",
            "p_nom": 2000,
            "marginal_cost": 13,
            "marginal_cost_quadratic": 0.01,
        }

        lines = network.of_type("Line")
        assert len(lines) == 1
        assert lines[0].name == "line_1"
        assert lines[0].metadata == {"bus0": "zone_1", "bus1": "zone_2", "x": 0.01, "s_nom": 400}


class TestReadComponentDefaultsStatusFiltering:
    """_read_component_defaults drops attributes whose registry `status` is
    "Output" (computed results, not settable input metadata) before they're
    ever read from a component's static table."""

    def test_excludes_output_status_attributes_from_metadata(self) -> None:
        components = _mock_components(
            "Widget",
            defaults={"input_attr": 0.0, "output_attr": 0.0},
            rows={"widget_1": {"input_attr": 1.0, "output_attr": 99.0}},
            status={"input_attr": "Input", "output_attr": "Output"},
        )
        network = SimpleNamespace(name="n", components=[components])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        widgets = result.of_type("Widget")
        assert len(widgets) == 1
        assert widgets[0].metadata == {"input_attr": 1.0}

    def test_keeps_all_attributes_when_status_column_absent(self) -> None:
        components = _mock_components(
            "Widget",
            defaults={"foo": 0.0},
            rows={"widget_1": {"foo": 1.0}},
        )
        network = SimpleNamespace(name="n", components=[components])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        widgets = result.of_type("Widget")
        assert widgets[0].metadata == {"foo": 1.0}

    def test_keeps_attributes_with_non_output_status(self) -> None:
        components = _mock_components(
            "Widget",
            defaults={"foo": 0.0, "bar": 0.0},
            rows={"widget_1": {"foo": 1.0, "bar": 2.0}},
            status={"foo": "Input", "bar": "Static or Series"},
        )
        network = SimpleNamespace(name="n", components=[components])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        widgets = result.of_type("Widget")
        assert widgets[0].metadata == {"foo": 1.0, "bar": 2.0}


class TestImportPypsaNetworkSkipsEmptyComponentGroups:
    """A components group with empty=True is skipped before its name/defaults/
    static are ever read -- a bare object with only `empty` set would raise if
    the code tried to read anything else from it, so this also proves the skip
    happens first."""

    def test_empty_component_group_is_skipped(self) -> None:
        empty_group = SimpleNamespace(empty=True)
        populated = _mock_components("Bus", defaults={"x": 0.0}, rows={"bus_1": {"x": 1.0}})
        network = SimpleNamespace(name="n", components=[empty_group, populated])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        assert len(result.components) == 1
        assert result.of_type("Bus")[0].name == "bus_1"


class TestCheckNonDefaultEdgeCases:
    """Edge cases in _check_non_default's comparison logic, exercised through
    the public import_network entry point."""

    def test_attribute_missing_from_static_table_is_treated_as_default(self) -> None:
        """A defaults table can list an attribute that a particular components
        group's static table never materialised as a column (e.g. it was never
        populated for any row). hasattr(component, field) is then False, and it
        must be silently treated as "at default", not raise."""
        defaults_df = pd.DataFrame({"default": {"foo": 0.0, "bar": 5.0}})
        static_df = pd.DataFrame({"foo": {"widget_1": 1.0}})
        components = SimpleNamespace(
            empty=False, name="Widget", defaults=defaults_df, static=static_df
        )
        network = SimpleNamespace(name="n", components=[components])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        widgets = result.of_type("Widget")
        assert len(widgets) == 1
        assert widgets[0].metadata == {"foo": 1.0}

    def test_nan_default_excludes_nan_actual_but_keeps_real_value(self) -> None:
        """Some registry attributes default to NaN. An actual value that is
        also NaN must be treated as "at default" (excluded); a real value must
        still be read and converted to a JSON-safe scalar."""
        defaults_df = pd.DataFrame({"default": {"nan_attr": float("nan")}})
        static_df = pd.DataFrame({"nan_attr": {"widget_1": float("nan"), "widget_2": 3.5}})
        components = SimpleNamespace(
            empty=False, name="Widget", defaults=defaults_df, static=static_df
        )
        network = SimpleNamespace(name="n", components=[components])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        widgets = {w.name: w for w in result.of_type("Widget")}
        assert widgets["widget_1"].metadata == {}
        assert widgets["widget_2"].metadata == {"nan_attr": 3.5}


# --- FakeNetwork: a pypsa-free stand-in whose *fresh* instances carry a standard
# type set, so type(instance)() reconstructs it exactly as type(pypsa.Network)()
# would. This exercises the real import seam (Steps 3-5) without importing pypsa.
_STD_LINE_TYPES = pd.DataFrame({"r_per_length": {STD_LINE: 0.642, STD_LINE_ALT: 0.306}})
_STD_TRAFO_TYPES = pd.DataFrame({"s_nom": {STD_TRAFO: 25.0}})


def _defaults_for(static: pd.DataFrame) -> dict[Any, Any]:
    """A default per column: "" for text, 0.0 for numeric — enough for the
    importer to diff each row against and capture the non-default values."""
    return {c: ("" if static[c].dtype == object else 0.0) for c in static.columns}


def _grp(name: str, static: pd.DataFrame, empty: bool = False) -> SimpleNamespace:
    # NOTE the `defaults` frame — the import loop reads it before any row.
    defaults = pd.DataFrame({"default": _defaults_for(static)})
    return SimpleNamespace(
        name=name, empty=empty or bool(static.empty), defaults=defaults, static=static
    )


def _type_col(refs: dict[str, str] | None) -> pd.DataFrame:
    if refs:
        return pd.DataFrame({"type": dict(refs)})
    return pd.DataFrame({"type": pd.Series(dtype=str)})


class FakeNetwork:
    """Default-constructible: FakeNetwork() carries only the standard type sets,
    so type(instance)() rebuilds them — the exact contract the importer needs."""

    def __init__(
        self,
        name: str = "fake",
        line_types: pd.DataFrame | None = None,
        transformer_types: pd.DataFrame | None = None,
        line_refs: dict[str, str] | None = None,
        transformer_refs: dict[str, str] | None = None,
        extra: list[SimpleNamespace] | None = None,
    ) -> None:
        self.name = name
        lt = _STD_LINE_TYPES if line_types is None else line_types
        tt = _STD_TRAFO_TYPES if transformer_types is None else transformer_types
        self.components = [
            _grp("Line", _type_col(line_refs)),
            _grp("LineType", lt),
            _grp("Transformer", _type_col(transformer_refs)),
            _grp("TransformerType", tt),
            *(extra or []),
        ]


def _import(network: Any) -> NetworkModel:
    return Framework.get(FRAMEWORK_NAME).import_network(network)


def _stored_line_type_names(result: NetworkModel) -> set[str]:
    return {c.name for c in result.of_type("LineType")}


def _stored_trafo_type_names(result: NetworkModel) -> set[str]:
    return {c.name for c in result.of_type("TransformerType")}


class TestImportClassifiesLineTypes:
    def test_stores_user_and_referenced_standard_drops_the_rest(self) -> None:
        instance = _STD_LINE_TYPES.copy()
        instance.loc["my_hvdc_type", "r_per_length"] = 0.01  # user-defined
        net = FakeNetwork(
            line_types=instance,
            line_refs={"l1": "my_hvdc_type", "l2": STD_LINE},  # both referenced
        )
        stored = _stored_line_type_names(_import(net))
        assert stored == {"my_hvdc_type", STD_LINE}  # 149 dropped: pristine + unref

    def test_referenced_standard_type_carries_its_values(self) -> None:
        net = FakeNetwork(line_refs={"l1": STD_LINE})
        stored = {c.name: c for c in _import(net).of_type("LineType")}
        # r_per_length differs from the group default, so it is captured as metadata.
        assert stored[STD_LINE].metadata["r_per_length"] == 0.642

    def test_edited_standard_type_is_stored_when_unreferenced(self) -> None:
        instance = _STD_LINE_TYPES.copy()
        instance.loc[STD_LINE_ALT, "r_per_length"] = 999.0
        stored = _stored_line_type_names(_import(FakeNetwork(line_types=instance)))
        assert stored == {STD_LINE_ALT}

    def test_unreferenced_standard_in_importer_is_dropped(self) -> None:
        # "created on an old version" == present, unreferenced, matches the importer's standard
        stored = _stored_line_type_names(_import(FakeNetwork()))  # instance == standard
        assert stored == set()


class TestImportClassifiesTransformerTypes:
    def test_user_and_referenced_standard_stored(self) -> None:
        instance = _STD_TRAFO_TYPES.copy()
        instance.loc["my_trafo", "s_nom"] = 100.0  # user-defined
        net = FakeNetwork(
            transformer_types=instance,
            transformer_refs={"t1": "my_trafo", "t2": STD_TRAFO},
        )
        assert _stored_trafo_type_names(_import(net)) == {"my_trafo", STD_TRAFO}


class TestImportExcludesSubNetwork:
    def test_subnetwork_components_are_not_stored(self) -> None:
        sub = _grp("SubNetwork", pd.DataFrame({"carrier": {"sub_0": "AC"}}))
        result = _import(FakeNetwork(extra=[sub]))
        assert result.of_type("SubNetwork") == []


class _RefLacksLineTypeTable:
    """A network whose *fresh* instance carries no LineType group, so the
    reconstructed reference has no standard LineType table — while a seeded
    instance does have one. Exercises the missing-standard-table fallback."""

    def __init__(self, seed: bool = False) -> None:
        self.name = "ref-lacks-line-types"
        self.components: list[SimpleNamespace] = []
        if seed:
            self.components.append(
                _grp("LineType", pd.DataFrame({"r_per_length": {"custom_type": 1.0}}))
            )


class TestImportMissingStandardTable:
    def test_missing_standard_table_keeps_all_rows_instead_of_crashing(self) -> None:
        # type(net)() -> _RefLacksLineTypeTable() has no LineType table; the seeded
        # instance does. Without a standard reference every row is user-defined.
        result = _import(_RefLacksLineTypeTable(seed=True))
        assert {c.name for c in result.of_type("LineType")} == {"custom_type"}


class TestImportHandlesOneShotComponents:
    def test_one_shot_components_iterable_is_fully_imported(self) -> None:
        # Use a generator to verify that the initial type-reference scan does not
        # consume the components before the import loop runs.
        bus = _grp("Bus", pd.DataFrame({"v_nom": {"b0": 10.0}}))
        net = SimpleNamespace(name="gen-net", components=(g for g in [bus]))
        result = _import(net)
        assert {c.name for c in result.of_type("Bus")} == {"b0"}
