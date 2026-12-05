"""Tests for the tz_ps_pypsa static components"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pandas as pd
import pytest
from pydantic import ValidationError
from pydantic_core import InitErrorDetails, PydanticCustomError
from tz_ps_models import (
    ComponentKey,
    Framework,
    InvalidNetworkFileError,
    NetworkFileWarning,
    NetworkModel,
)
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.models import Bus, parse_component
from tz_ps_pypsa.statics import build_type_names_to_keep

# Real PyPSA v1.3.0 standard type names, named once so a version rename is a
# single-line change rather than a hunt across every fixture and assertion.
STD_LINE = "NAYY 4x50 SE"
STD_LINE_ALT = "149-AL1/24-ST1A 10.0"
STD_TRAFO = "25 MVA 110/20 kV"


def _mock_components(
    component_type: str,
    defaults: dict[str, Any],
    rows: dict[str, dict[str, Any]],
    status: dict[str, str] | None = None,
    undeclared: dict[str, dict[str, Any]] | None = None,
) -> SimpleNamespace:
    """Build a duck-typed stand-in for a pypsa.Components table, without depending
    on pypsa itself: `defaults` is the registry-default value per attribute, and
    `rows` gives the per-component overrides (missing attributes fall back to
    their default, mirroring how pypsa.Network.add() fills in the static table).
    `status` optionally mirrors the registry's per-attribute "status" column
    (e.g. "Input" vs "Output"), used to exercise the Output-filtering in
    _read_component_defaults. `undeclared` adds static columns that appear in no
    defaults row, as a file written by a fork of the framework carries."""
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
    for column, by_name in (undeclared or {}).items():
        static_df[column] = [by_name.get(name) for name in static_df.index]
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
    """Unit tests for the pure build_type_names_to_keep decision (issue #66 Examples)."""

    def test_user_defined_and_referenced_is_stored(self) -> None:
        instance = pd.DataFrame({"r_per_length": {"my_hvdc_type": 0.01}})
        keep = build_type_names_to_keep(instance, STANDARD, referenced_names={"my_hvdc_type"})
        assert keep == {"my_hvdc_type"}

    def test_user_defined_but_unreferenced_is_stored(self) -> None:
        instance = pd.DataFrame({"r_per_length": {"my_unused_type": 0.05}})
        assert build_type_names_to_keep(instance, STANDARD, set()) == {"my_unused_type"}

    def test_standard_type_referenced_is_stored(self) -> None:
        instance = STANDARD.copy()
        keep = build_type_names_to_keep(instance, STANDARD, referenced_names={STD_LINE})
        assert STD_LINE in keep

    def test_edited_standard_type_is_stored_even_if_unreferenced(self) -> None:
        instance = STANDARD.copy()
        instance.loc[STD_LINE, "r_per_length"] = 999.0
        assert build_type_names_to_keep(instance, STANDARD, set()) == {STD_LINE}

    def test_nan_column_is_not_treated_as_an_edit(self) -> None:
        """A standard NaN column, matched by a NaN in the instance, is not an edit.

        Both rows share the same name and a NaN c_per_length, so the only thing
        under test is NaN-vs-NaN equality: a plain != would call this an edit and
        wrongly keep it, which is exactly what _scalars_equal must prevent.
        """
        standard = pd.DataFrame({"c_per_length": {"T": float("nan")}})
        instance = pd.DataFrame({"c_per_length": {"T": float("nan")}})
        assert build_type_names_to_keep(instance, standard, set()) == set()

    def test_edit_in_instance_only_column_is_detected(self) -> None:
        """A column present on the instance but not the standard reference is a
        user customisation: a non-null value there means the type is edited and
        must be kept, even though every shared column matches the standard."""
        standard = pd.DataFrame({"r_per_length": {"T": 0.5}})
        instance = pd.DataFrame({"r_per_length": {"T": 0.5}, "custom": {"T": 9.9}})
        assert build_type_names_to_keep(instance, standard, set()) == {"T"}

    def test_standard_only_column_is_not_a_phantom_edit(self) -> None:
        """A column the standard has but the instance lacks entirely is a schema
        difference, not a per-row edit: a pristine unreferenced standard type
        must still be dropped, not retained as if edited."""
        standard = pd.DataFrame({"r_per_length": {"T": 0.5}, "references": {"T": "ref"}})
        instance = pd.DataFrame({"r_per_length": {"T": 0.5}})
        assert build_type_names_to_keep(instance, standard, set()) == set()


class TestFrameworkName:
    def test_check_framework_name(self) -> None:
        assert FRAMEWORK_NAME == "PyPSA"


class TestFrameworkImportNetwork:
    def test_import_network_reads_mock_example_1(self) -> None:
        mock_network = _mock_example_1_network()
        framework = Framework.get(FRAMEWORK_NAME)

        network = framework.import_network(mock_network)

        assert isinstance(network, NetworkModel)
        assert network.name == mock_network.name
        assert len(network.components) == 7

        buses = network.list_components("Bus")
        assert len(buses) == 2
        assert buses[0].name == "zone_1"
        assert buses[0].metadata == {}
        assert buses[1].name == "zone_2"
        assert buses[1].metadata == {}

        loads = network.list_components("Load")
        assert len(loads) == 2
        assert loads[0].name == "load_1"
        assert loads[0].metadata == {"bus": "zone_1", "p_set": 500}
        assert loads[1].name == "load_2"
        assert loads[1].metadata == {"bus": "zone_2", "p_set": 1500}

        generators = network.list_components("Generator")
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

        lines = network.list_components("Line")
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

        widgets = result.list_components("Widget")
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

        widgets = result.list_components("Widget")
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

        widgets = result.list_components("Widget")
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
        assert result.list_components("Bus")[0].name == "bus_1"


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

        widgets = result.list_components("Widget")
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

        widgets = {w.name: w for w in result.list_components("Widget")}
        assert widgets["widget_1"].metadata == {}
        assert widgets["widget_2"].metadata == {"nan_attr": 3.5}

    def test_a_narrow_float_that_differs_from_the_default_is_kept(self) -> None:
        """A ``float32`` column holds 0.1 as 0.10000000149011612, which is not the
        framework default of 0.1. The comparison must not take the narrower width, which
        reads the two as one number and leaves the value out."""
        defaults_df = pd.DataFrame({"default": {"p_max_pu": 0.1}})
        static_df = pd.DataFrame({"p_max_pu": pd.Series({"gen_1": 0.1}, dtype="float32")})
        components = SimpleNamespace(
            empty=False, name="Generator", defaults=defaults_df, static=static_df
        )
        network = SimpleNamespace(name="n", components=[components])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        generators = result.list_components("Generator")
        assert generators[0].metadata == {"p_max_pu": pytest.approx(0.1)}
        assert generators[0].metadata["p_max_pu"] != 0.1

    def test_a_column_name_the_frame_holds_twice_reads_the_first_of_them(self) -> None:
        """A caller can hand the importer a frame holding two columns of one name, where
        ``statics[name]`` answers a frame rather than a column. The reader must take the
        first of them, which is the one a row held under that name."""
        defaults_df = pd.DataFrame({"default": {"p_nom": 0.0}})
        static_df = pd.DataFrame(
            [[40.0, 50.0, 1.0, 2.0]],
            index=["gen_1"],
            columns=["p_nom", "p_nom", "x_coord", "x_coord"],
        )
        components = SimpleNamespace(
            empty=False, name="Generator", defaults=defaults_df, static=static_df
        )
        network = SimpleNamespace(name="n", components=[components])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        generators = result.list_components("Generator")
        assert generators[0].metadata == {"p_nom": 40.0}
        assert generators[0].unmapped == {"x_coord": 1.0}

    def test_an_integer_a_float_default_cannot_tell_apart_is_kept(self) -> None:
        """An ``int64`` column compared against a float default takes the float's 53 bits
        of mantissa, which reads 2**53 + 1 as equal to a default of 2**53. The import must
        keep the value the file holds."""
        defaults_df = pd.DataFrame({"default": {"p_nom": float(2**53)}})
        static_df = pd.DataFrame({"p_nom": pd.Series({"gen_1": 2**53 + 1}, dtype="int64")})
        components = SimpleNamespace(
            empty=False, name="Generator", defaults=defaults_df, static=static_df
        )
        network = SimpleNamespace(name="n", components=[components])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        generators = result.list_components("Generator")
        assert generators[0].metadata == {"p_nom": 2**53 + 1}

    def test_a_sparse_column_still_imports(self) -> None:
        """A caller can hand the importer a column of a sparse dtype, which reports no
        width. The comparison must read it rather than fail on the dtype."""
        defaults_df = pd.DataFrame({"default": {"p_nom": 0.0}})
        static_df = pd.DataFrame(
            {"p_nom": pd.Series(pd.arrays.SparseArray([0.0, 40.0]), index=["gen_1", "gen_2"])}
        )
        components = SimpleNamespace(
            empty=False, name="Generator", defaults=defaults_df, static=static_df
        )
        network = SimpleNamespace(name="n", components=[components])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        generators = {one.name: one for one in result.list_components("Generator")}
        assert generators["gen_1"].metadata == {}
        assert generators["gen_2"].metadata == {"p_nom": 40.0}

    def test_a_nullable_column_with_an_absent_value_still_imports(self) -> None:
        """A caller can hand the importer a column of a nullable dtype, whose absent
        value is ``pd.NA``. The column comparison must not fail the file over it: every
        row imports, and the absent value is left out."""
        defaults_df = pd.DataFrame({"default": {"p_nom": 0.0}})
        static_df = pd.DataFrame(
            {"p_nom": pd.Series({"gen_1": 1.5, "gen_2": pd.NA, "gen_3": 0.0}, dtype="Float64")}
        )
        components = SimpleNamespace(
            empty=False, name="Generator", defaults=defaults_df, static=static_df
        )
        network = SimpleNamespace(name="n", components=[components])
        framework = Framework.get(FRAMEWORK_NAME)

        result = framework.import_network(network)

        generators = {one.name: one for one in result.list_components("Generator")}
        assert generators["gen_1"].metadata == {"p_nom": 1.5}
        assert generators["gen_2"].metadata == {}
        assert generators["gen_3"].metadata == {}


# --- FakeNetwork: a pypsa-free stand-in whose *fresh* instances carry a standard
# type set, so type(instance)() reconstructs it exactly as type(pypsa.Network)()
# would. This exercises the real import seam (Steps 3-5) without importing pypsa.
def _catalogue_rows(component_type: str, column: str, names: list[str]) -> pd.DataFrame:
    """A slice of the catalogue the importer compares against, taken from the registry.

    Written out by hand these drifted: one value was 0.306 where the shipped catalogue
    says 0.194, so a row that is pristine read as edited the moment the real catalogue
    became authoritative.
    """
    from tz_ps_pypsa.registry import build_standard_type_table

    return build_standard_type_table(component_type).loc[names, [column]].copy()


_STD_LINE_TYPES = _catalogue_rows("LineType", "r_per_length", [STD_LINE, STD_LINE_ALT])
_STD_TRAFO_TYPES = _catalogue_rows("TransformerType", "s_nom", [STD_TRAFO])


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
    """A stand-in for a loaded network, carrying its own type tables.

    It no longer has to be constructible without arguments: the catalogue the importer
    compares against comes from the registry, not from a second network of this class."""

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
    return {c.name for c in result.list_components("LineType")}


def _stored_trafo_type_names(result: NetworkModel) -> set[str]:
    return {c.name for c in result.list_components("TransformerType")}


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
        stored = {c.name: c for c in _import(net).list_components("LineType")}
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
        assert result.list_components("SubNetwork") == []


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
        assert {c.name for c in result.list_components("LineType")} == {"custom_type"}


class TestImportHandlesOneShotComponents:
    def test_one_shot_components_iterable_is_fully_imported(self) -> None:
        # Use a generator to verify that the initial type-reference scan does not
        # consume the components before the import loop runs.
        bus = _grp("Bus", pd.DataFrame({"v_nom": {"b0": 10.0}}))
        net = SimpleNamespace(name="gen-net", components=(g for g in [bus]))
        result = _import(net)
        assert {c.name for c in result.list_components("Bus")} == {"b0"}


class TestUndeclaredStaticColumns:
    """A file may carry columns the installed framework does not declare - a fork
    adding its own inputs, or a newer version. They were dropped without a trace,
    because the import walks the declared defaults and never sees the rest.
    """

    @staticmethod
    def _bus_network(undeclared: dict[str, dict[str, Any]]) -> SimpleNamespace:
        buses = _mock_components(
            "Bus",
            defaults={"v_nom": 1.0, "carrier": "AC"},
            rows={"z1": {"v_nom": 380.0}},
            undeclared=undeclared,
        )
        return SimpleNamespace(name="n", components=[buses], snapshots=None)

    @staticmethod
    def _bus(model: NetworkModel) -> Any:
        component = model.find_component(ComponentKey("z1", "Bus"))
        assert component is not None
        return component

    def test_an_undeclared_column_is_carried(self) -> None:
        model = _import(self._bus_network({"min_self_sufficiency": {"z1": 0.6}}))

        assert self._bus(model).unmapped == {"min_self_sufficiency": 0.6}

    def test_a_text_column_is_carried_too(self) -> None:
        # The reason these travel in a field rather than as parameters: a parameter
        # holds numbers, and a framework's own columns are not all numeric.
        model = _import(self._bus_network({"country": {"z1": "DE"}}))

        assert self._bus(model).unmapped == {"country": "DE"}

    def test_the_component_keeps_its_typed_model(self) -> None:
        # Putting the value in the component body instead would fail the typed
        # model's extra="forbid" and drop the component to a generic one, which
        # trades away validation for the very values being rescued.
        model = _import(self._bus_network({"min_self_sufficiency": {"z1": 0.6}}))

        assert isinstance(self._bus(model), Bus)

    def test_a_null_value_is_not_carried(self) -> None:
        # A column present for one component type but empty for this row means the
        # row has no value, not a value of NaN.
        model = _import(self._bus_network({"min_self_sufficiency": {"z1": None}}))

        assert self._bus(model).unmapped == {}

    def test_it_is_not_reported_as_an_attribute(self) -> None:
        # Nothing declares these, so they must not read as attributes of the type.
        model = _import(self._bus_network({"country": {"z1": "DE"}}))

        assert "country" not in self._bus(model).metadata

    def test_the_carried_values_survive_validation(self) -> None:
        model = _import(self._bus_network({"min_self_sufficiency": {"z1": 0.6}}))

        model.validate_values()


class TestRowsWithNoName:
    """A framework may write a row whose name is empty as its placeholder for
    "unset" - PyPSA does, as the Carrier that `carrier=''` points at. A component
    needs a name, so the row is skipped rather than failing the whole import.
    """

    @staticmethod
    def _carrier_network(
        rows: dict[str, dict[str, Any]],
        undeclared: dict[str, dict[str, Any]] | None = None,
    ) -> SimpleNamespace:
        carriers = _mock_components(
            "Carrier",
            defaults={"co2_emissions": 0.0, "nice_name": ""},
            rows=rows,
            undeclared=undeclared,
        )
        return SimpleNamespace(name="n", components=[carriers], snapshots=None)

    def test_the_rest_of_the_file_still_imports(self) -> None:
        model = _import(self._carrier_network({"": {}, "coal": {"co2_emissions": 0.3}}))

        assert {c.name for c in model.components} == {"coal"}

    def test_a_blank_name_is_skipped_the_same_as_an_empty_one(self) -> None:
        model = _import(self._carrier_network({"   ": {}, "coal": {}}))

        assert {c.name for c in model.components} == {"coal"}

    def test_skipping_a_row_that_held_nothing_is_reported_quietly(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Every value equal to its default means the row carried no information, so
        # there is nothing to lose and nothing to alarm anyone about.
        with caplog.at_level("WARNING"):
            _import(self._carrier_network({"": {}, "coal": {}}))

        assert [r for r in caplog.records if r.levelname == "WARNING"] == []

    def test_skipping_a_row_that_held_data_is_warned_about(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # A non-default value on an unnamed row is real data going missing, which is
        # the one case worth interrupting someone for.
        with caplog.at_level("WARNING"):
            _import(self._carrier_network({"": {"co2_emissions": 0.9}, "coal": {}}))

        located = [NetworkFileWarning.find_in_log_record(r) for r in caplog.records]
        [warning] = [found for found in located if found is not None]
        assert warning.location == "Carrier"
        assert "co2_emissions" in warning.message

    def test_a_value_only_in_an_undeclared_column_is_warned_about(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Arrange
        network = self._carrier_network({"": {}, "coal": {}}, undeclared={"x-coord": {"": 4.0}})

        # Act
        with caplog.at_level("WARNING"):
            _import(network)

        # Assert
        warnings = [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
        assert any("'x-coord'" in message for message in warnings)


class TestTheGenericFallback:
    """A component the registry cannot validate is stored as a generic one rather than
    failing the import. That is a gap in the registry, so it has to leave a trace: the
    projection check counts it after the fact, and this is the signal at the time.
    """

    @staticmethod
    def _network_with_a_bad_row() -> SimpleNamespace:
        # A type the registry does not declare is what the typed models refuse as a whole;
        # a value refused at one field is left out instead, so it does not reach here.
        widgets = _mock_components("Widget", defaults={"size": 1.0}, rows={"z1": {"size": 2.0}})
        return SimpleNamespace(name="n", components=[widgets], snapshots=None)

    def test_the_component_is_still_imported(self) -> None:
        model = _import(self._network_with_a_bad_row())

        assert model.find_component(ComponentKey("z1", "Widget")) is not None

    def test_falling_back_is_warned_about(self, caplog: pytest.LogCaptureFixture) -> None:
        with caplog.at_level("WARNING"):
            _import(self._network_with_a_bad_row())

        located = [NetworkFileWarning.find_in_log_record(r) for r in caplog.records]
        assert "Widget.z1" in [found.location for found in located if found is not None]

    def test_falling_back_is_located_at_the_component(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Act
        with caplog.at_level("WARNING"):
            _import(self._network_with_a_bad_row())

        # Assert
        located = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]
        assert [warning.location for warning in located if warning is not None] == ["Widget.z1"]

    def test_a_component_the_registry_validates_is_not_warned_about(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        good = _mock_components("Bus", defaults={"v_nom": 1.0}, rows={"z1": {"v_nom": 380.0}})
        with caplog.at_level("WARNING"):
            _import(SimpleNamespace(name="n", components=[good], snapshots=None))

        assert [r for r in caplog.records if r.levelname == "WARNING"] == []


class TestUndeclaredColumnsThatAreAwkward:
    """Undeclared columns come from forks and newer versions, which is exactly where
    odd names and odd types live. The field exists so an import loses nothing, so
    neither may be dropped without saying so.
    """

    @staticmethod
    def _bus_network(undeclared: dict[str, Any]) -> SimpleNamespace:
        static = pd.DataFrame({"v_nom": [380.0]}, index=["z1"])
        for column, value in undeclared.items():
            static[column] = [value]
        buses = SimpleNamespace(
            empty=False,
            name="Bus",
            defaults=pd.DataFrame({"default": {"v_nom": 1.0}}),
            static=static,
        )
        return SimpleNamespace(name="n", components=[buses], snapshots=None)

    def test_a_column_name_that_is_not_an_identifier_is_still_carried(self) -> None:
        # itertuples renames a column it cannot make an attribute of, so reading the
        # value off the row by name silently missed these.
        model = _import(self._bus_network({"x-coord": 1.0, "2020_cap": 2.0}))

        carried = model.find_component(ComponentKey("z1", "Bus"))
        assert carried is not None
        assert carried.unmapped == {"x-coord": 1.0, "2020_cap": 2.0}

    def test_a_value_the_field_cannot_hold_does_not_fail_the_import(self) -> None:
        # The generic fallback validates `unmapped` too, so a value it refuses used to
        # raise a second time from inside the handler and take the whole file with it.
        model = _import(self._bus_network({"commissioned": pd.Timestamp("2020-01-01")}))

        assert model.find_component(ComponentKey("z1", "Bus")) is not None

    def test_a_value_the_field_cannot_hold_is_warned_about(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level("WARNING"):
            _import(self._bus_network({"commissioned": pd.Timestamp("2020-01-01")}))

        located = [NetworkFileWarning.find_in_log_record(r) for r in caplog.records]
        places = [found.location for found in located if found is not None]
        assert "Bus.z1.commissioned" in places

    def test_the_rest_of_the_row_survives_a_value_that_cannot_be_held(self) -> None:
        model = _import(
            self._bus_network({"commissioned": pd.Timestamp("2020-01-01"), "region": "north"})
        )

        carried = model.find_component(ComponentKey("z1", "Bus"))
        assert carried is not None
        assert carried.unmapped == {"region": "north"}


class TestTheStandardCatalogueComesFromTheRegistry:
    """Deciding which type rows to keep needs the catalogue PyPSA ships, and that used
    to mean building a second network of the same class. The registry carries it now,
    so importing needs nothing constructible and nothing running.
    """

    class _NotConstructible(SimpleNamespace):
        def __init__(self, **kwargs: Any) -> None:
            if not kwargs:
                raise RuntimeError("this class cannot be built without its data")
            super().__init__(**kwargs)

    def test_importing_does_not_rebuild_the_network_class(self) -> None:
        # The object carries its own data and its class refuses to be constructed
        # empty, which is what a reader projecting a file will hand over.
        network = self._NotConstructible(
            name="n",
            components=[
                _mock_components("Bus", defaults={"v_nom": 1.0}, rows={"z1": {"v_nom": 380.0}})
            ],
            snapshots=None,
        )

        model = _import(network)

        assert {c.name for c in model.components} == {"z1"}

    def test_the_catalogue_is_the_one_the_registry_carries(self) -> None:
        from tz_ps_pypsa.registry import build_standard_type_table

        table = build_standard_type_table("LineType")

        assert len(table) == 59
        assert "NAYY 4x50 SE" in table.index

    def test_a_type_the_catalogue_does_not_name_is_user_defined(self) -> None:
        from tz_ps_pypsa.registry import build_standard_type_table

        assert "my_hvdc_type" not in build_standard_type_table("LineType").index

    def test_a_component_type_with_no_catalogue_answers_empty(self) -> None:
        # Only two component types have one, and asking about a third must not raise.
        from tz_ps_pypsa.registry import build_standard_type_table

        assert build_standard_type_table("Generator").empty


class TestASpellingThatDiffersOnlyByCase:
    """A file may hold `v_nom` and `V_nom` on the same component.

    The registry says which spelling it declares, so the declared one becomes an
    attribute and the other is carried in `unmapped`. Neither is dropped: the framework
    keeps both as separate columns too, and nothing here can know the second is a
    mis-spelling of the first rather than a quantity of its own. What it must not do is
    stay quiet, because asking a component whether it holds `v_nom` does not look in
    `unmapped`, so half the answer sits where the question does not reach.
    """

    @staticmethod
    def _network() -> SimpleNamespace:
        components = _mock_components(
            "Bus",
            defaults={"v_nom": 1.0},
            rows={"b1": {"v_nom": 380.0}},
            undeclared={"V_nom": {"b1": 999.0}},
        )
        return SimpleNamespace(name="n", components=[components], snapshots=None)

    def test_the_declared_spelling_becomes_an_attribute(self) -> None:
        model = _import(self._network())

        assert model.components[0].metadata["v_nom"] == 380.0

    def test_the_other_spelling_is_kept_rather_than_dropped(self) -> None:
        model = _import(self._network())

        assert model.components[0].unmapped["V_nom"] == 999.0

    def test_the_clash_is_reported(self, caplog: pytest.LogCaptureFixture) -> None:
        with caplog.at_level("WARNING"):
            _import(self._network())

        located = [NetworkFileWarning.find_in_log_record(r) for r in caplog.records]
        [warning] = [found for found in located if found is not None]
        assert warning.attribute == "V_nom"
        assert "'v_nom'" in warning.message

    def test_the_clash_is_located_at_the_column_without_reading_as_a_component(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Act
        with caplog.at_level("WARNING"):
            _import(self._network())

        # Assert
        located = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]
        assert [warning.location for warning in located if warning is not None] == ["Bus..V_nom"]

    def test_an_ordinary_undeclared_column_is_not_reported(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Undeclared columns are the normal case and already travel in `unmapped`.
        # Warning about every one would bury the clash this exists to surface.
        components = _mock_components(
            "Bus",
            defaults={"v_nom": 1.0},
            rows={"b1": {"v_nom": 380.0}},
            undeclared={"x_coord": {"b1": 12.0}},
        )

        with caplog.at_level("WARNING"):
            _import(SimpleNamespace(name="n", components=[components], snapshots=None))

        assert [r.getMessage() for r in caplog.records if r.levelname == "WARNING"] == []


class TestImportRefusesAComponentWithoutItsRequiredValue:
    def test_an_invalid_bus_fails_the_import_naming_the_generator(self) -> None:
        # Arrange
        generators = _mock_components(
            "Generator",
            defaults={"bus": "", "p_nom": 0.0},
            rows={"gen_1": {"bus": 5, "p_nom": "lots"}},
        )
        network = SimpleNamespace(name="n", components=[generators], snapshots=None)

        # Act
        with pytest.raises(InvalidNetworkFileError) as refused:
            _import(network)

        # Assert
        assert [(problem.type, problem.location) for problem in refused.value.problems] == [
            ("value-required", "Generator.gen_1.bus")
        ]


class TestImportLeavesOutEveryInvalidPortValue:
    def test_two_invalid_port_values_are_both_left_unset(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Arrange
        links = _mock_components(
            "Link",
            defaults={"bus0": "", "bus1": "", "p_nom": 0.0, "efficiency2": 1.0, "efficiency3": 1.0},
            rows={
                "l1": {
                    "bus0": "a",
                    "bus1": "b",
                    "p_nom": 5.0,
                    "efficiency2": "x",
                    "efficiency3": "y",
                }
            },
        )
        network = SimpleNamespace(name="n", components=[links], snapshots=None)

        # Act
        with caplog.at_level("WARNING"):
            model = _import(network)

        # Assert
        link = model.find_component(ComponentKey("l1", "Link"))
        assert type(link).__name__ == "Link"
        located = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]
        assert sorted(warning.location for warning in located if warning is not None) == [
            "Link.l1.efficiency2",
            "Link.l1.efficiency3",
        ]


class TestTheGenericFallbackAfterAValueIsLeftOut:
    """A rebuild without a refused value can still be refused as a whole, by a model
    validator weighing fields together. The generic component it falls back to must not
    take the refused value back."""

    @staticmethod
    def _refuse_a_generator_without_p_nom(monkeypatch: pytest.MonkeyPatch) -> None:
        # No registry model refuses a combination at no single field today, so this stand-in
        # for `parse_component` refuses one.
        def refusing(metadata: dict[str, Any]) -> Any:
            if metadata["component_type"] == "Generator" and "p_nom" not in metadata:
                raise ValidationError.from_exception_data(
                    "Generator",
                    [
                        InitErrorDetails(
                            type=PydanticCustomError("combination", "these do not go together"),
                            loc=("Generator",),
                            input=metadata,
                        )
                    ],
                )
            return parse_component(metadata)

        monkeypatch.setattr("tz_ps_pypsa.statics.parse_component", refusing)

    @staticmethod
    def _network() -> SimpleNamespace:
        generators = _mock_components(
            "Generator",
            defaults={"bus": "", "p_nom": 0.0, "marginal_cost": 0.0},
            rows={"g0": {"bus": "b", "p_nom": "lots", "marginal_cost": 7.0}},
        )
        return SimpleNamespace(name="n", components=[generators], snapshots=None)

    def test_the_refused_value_is_left_out_and_warned(
        self, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Arrange
        self._refuse_a_generator_without_p_nom(monkeypatch)

        # Act
        with caplog.at_level("WARNING"):
            model = _import(self._network())

        # Assert
        generator = model.find_component(ComponentKey("g0", "Generator"))
        assert generator is not None
        assert "p_nom" not in generator.metadata
        assert generator.metadata["marginal_cost"] == 7.0
        located = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]
        assert sorted(
            (warning.location, warning.value_left_out) for warning in located if warning
        ) == [("Generator.g0", False), ("Generator.g0.p_nom", True)]

    def test_the_fallback_reports_the_refusal_that_caused_it(
        self, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
    ) -> None:
        # Arrange
        self._refuse_a_generator_without_p_nom(monkeypatch)

        # Act
        with caplog.at_level("WARNING"):
            _import(self._network())

        # Assert
        fallback = [r.getMessage() for r in caplog.records if "generic component" in r.getMessage()]
        assert len(fallback) == 1
        assert "these do not go together" in fallback[0]


@pytest.mark.parametrize("chosen_type", ["Bus", "bus", " Bus\xa0"])
def test_a_reference_typed_by_another_field_names_the_stripped_name(chosen_type: str) -> None:
    # Arrange
    buses = _mock_components("Bus", defaults={"v_nom": 1.0}, rows={"b0\xa0": {}})
    shapes = _mock_components(
        "Shape",
        defaults={"component": "", "idx": "", "type": ""},
        rows={"s0": {"component": chosen_type, "idx": "b0\xa0"}},
    )

    # Act
    model = _import(SimpleNamespace(name="shapes", components=[buses, shapes]))

    # Assert
    shape = model.find_component(ComponentKey("s0", "Shape"))
    assert shape is not None
    assert shape.metadata["idx"] == "b0"
