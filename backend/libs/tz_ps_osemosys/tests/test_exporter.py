"""Writing a network back out as otoole CSVs."""

from __future__ import annotations

import csv
from pathlib import Path
from typing import Any

import pytest

DATA = Path(__file__).parent / "data"


def _described(name: str, component_type: str, **metadata: bool | int | float | str) -> Any:
    """A component carrying metadata, which reaches it as extra fields."""
    from tz_ps_models.component import ComponentModel

    return ComponentModel(name=name, component_type=component_type, **metadata)


def _rows(path: Path) -> list[dict[str, str]]:
    with path.open(newline="") as handle:
        return list(csv.DictReader(handle))


def test_a_series_is_written_back_one_row_per_year(tmp_path: Path) -> None:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    imported = import_folder(DATA / "csv", config, name="two-region")

    export_folder(imported.network, config, tmp_path)

    rows = _rows(tmp_path / "CapitalCost.csv")
    assert [c for c in rows[0]] == ["REGION", "TECHNOLOGY", "YEAR", "VALUE"]
    stated = {(r["REGION"], r["TECHNOLOGY"], r["YEAR"]): float(r["VALUE"]) for r in rows}
    assert stated[("REG1", "PWR_GAS", "2025")] == 1000.0
    assert stated[("REG2", "PWR_GAS", "2030")] == 1000.0


def test_a_constant_is_written_back_as_one_row(tmp_path: Path) -> None:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    imported = import_folder(DATA / "csv", config, name="two-region")

    export_folder(imported.network, config, tmp_path)

    rows = _rows(tmp_path / "OperationalLife.csv")
    assert [c for c in rows[0]] == ["REGION", "TECHNOLOGY", "VALUE"]
    assert len(rows) == 2
    assert all(float(r["VALUE"]) == 30.0 for r in rows)


def test_exporting_another_frameworks_network_is_refused(tmp_path: Path) -> None:
    from tz_ps_models.network import NetworkModel
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import WrongFrameworkError
    from tz_ps_osemosys.exporter import export_folder

    network = NetworkModel(name="a-pypsa-network", framework_name="pypsa")

    with pytest.raises(WrongFrameworkError, match="pypsa"):
        export_folder(network, load_config(DATA / "config.yaml"), tmp_path)


ATLANTIS = Path(__file__).parents[3] / "tests" / "data" / "osemosys" / "Atlantis_BAU.txt"


def _as_sets(csv_dir: Path) -> dict[str, list[str]]:
    """Every set file in a folder, as {set name: members}.

    A parameter file has index columns beside VALUE; a set file has VALUE alone.
    """
    sets: dict[str, list[str]] = {}
    for path in sorted(csv_dir.glob("*.csv")):
        with path.open(newline="") as handle:
            header = next(csv.reader(handle), [])
        # Read from the header, not the rows: a parameter file with no rows still
        # declares its index columns, and treating it as a set would compare the
        # wrong thing.
        if header == ["VALUE"]:
            sets[path.stem] = sorted(row["VALUE"] for row in _rows(path))
    return sets


def _as_cells(csv_dir: Path) -> dict[tuple[str, ...], float]:
    """Every parameter cell in a folder, as {(parameter, *index): value}.

    Order-independent and format-independent, so a difference is a difference in
    the data rather than in how it was written down.
    """
    cells: dict[tuple[str, ...], float] = {}
    for path in sorted(csv_dir.glob("*.csv")):
        rows = _rows(path)
        if not rows or "VALUE" not in rows[0]:
            continue
        keys = [c for c in rows[0] if c != "VALUE"]
        if not keys:
            continue  # a set, not a parameter
        for row in rows:
            cells[(path.stem, *(row[key] for key in keys))] = float(row["VALUE"])
    return cells


def test_atlantis_round_trips_against_an_independent_conversion(tmp_path: Path) -> None:
    """Import then export, judged against otoole's own conversion of the source.

    The oracle is produced by otoole alone, untouched by this package, so this
    checks the values themselves rather than that our importer and exporter
    agree with each other.
    """
    from otoole import convert
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.io import import_datafile

    config_path = DATA / "osemosys-full.yaml"

    oracle = tmp_path / "oracle"
    convert(str(config_path), "datafile", "csv", str(ATLANTIS), str(oracle))

    imported = import_datafile(ATLANTIS, config_path, name="atlantis")
    ours = export_folder(imported.network, load_config(config_path), tmp_path / "ours")

    expected, produced = _as_cells(oracle), _as_cells(ours)
    missing = {k: v for k, v in expected.items() if k not in produced}
    invented = {k: v for k, v in produced.items() if k not in expected}
    differing = {
        k: (expected[k], produced[k])
        for k in expected.keys() & produced.keys()
        if expected[k] != produced[k]
    }

    # The sets too: a folder whose parameter values match but whose sets are
    # empty is not a model any OSeMOSYS tool can read.
    assert _as_sets(ours) == _as_sets(oracle)

    assert not missing, f"{len(missing)} cells lost, e.g. {list(missing)[:3]}"
    assert not invented, f"{len(invented)} cells invented, e.g. {list(invented)[:3]}"
    assert not differing, f"{len(differing)} cells changed, e.g. {list(differing.items())[:3]}"


def test_a_parameter_missing_a_coordinate_the_model_indexes_by_is_refused(
    tmp_path: Path,
) -> None:
    # A network built through the model API rather than the importer need not
    # carry every coordinate the configuration indexes by.
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.network import NetworkModel
    from tz_ps_models.parameter import Parameter
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingCoordinateError
    from tz_ps_osemosys.exporter import export_folder

    network = NetworkModel(name="hand-built", framework_name="OSeMOSYS", timesteps=("2025",))
    technology = ComponentModel(name="PWR_GAS", component_type="technology")
    technology.set_parameter(
        Parameter(attribute="CapitalCost", values=(1.0,)), check_capability=False
    )
    network.add_or_replace(technology)

    with pytest.raises(MissingCoordinateError, match="region"):
        export_folder(network, load_config(DATA / "config.yaml"), tmp_path)


def test_the_two_region_model_round_trips_including_trade(tmp_path: Path) -> None:
    """The Atlantis round trip cannot see trade - that model has none.

    Swapping the two ends of a trade link on the way out is invisible without
    this: the import side pins direction, the export side did not.
    """
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    imported = import_folder(DATA / "csv", config, name="two-region")
    ours = export_folder(imported.network, config, tmp_path / "ours")

    assert _as_sets(ours) == _as_sets(DATA / "csv")
    assert _as_cells(ours) == _as_cells(DATA / "csv")

    # And directly: the link's two ends must not have swapped.
    routes = {(row["REGION"], row["_REGION"]) for row in _rows(ours / "TradeRoute.csv")}
    assert routes == {("REG1", "REG2"), ("REG2", "REG1")}


def test_a_second_export_does_not_leave_the_first_ones_data_behind(tmp_path: Path) -> None:
    # A parameter with no rows is simply not written, so without clearing, data
    # the network no longer holds survives - and re-importing resurrects it.
    from tz_ps_models.component import ComponentKey
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    imported = import_folder(DATA / "csv", config, name="two-region")
    out = tmp_path / "out"
    export_folder(imported.network, config, out)
    assert (out / "YearSplit.csv").exists()

    time_definition = imported.network.get(
        ComponentKey(name="TIME_DEFINITION", component_type="time_definition")
    )
    assert time_definition is not None
    for held in time_definition.parameters_for("YearSplit"):
        time_definition.remove_series("YearSplit", coordinates=held.coordinates)

    export_folder(imported.network, config, out)

    assert not (out / "YearSplit.csv").exists()
    again = import_folder(out, config, name="again")
    reloaded = again.network.get(
        ComponentKey(name="TIME_DEFINITION", component_type="time_definition")
    )
    assert reloaded is not None
    assert reloaded.parameters_for("YearSplit") == ()


def test_a_parameter_the_configuration_cannot_express_is_refused(tmp_path: Path) -> None:
    # Skipping it silently loses data the network holds; the configuration
    # decides what a model contains, so a mismatch is the caller's to resolve.
    from tz_ps_models.component import ComponentKey
    from tz_ps_models.parameter import Parameter, normalise_coordinates
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UnwritableParameterError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    imported = import_folder(DATA / "csv", config, name="two-region")
    gas = imported.network.get(ComponentKey(name="PWR_GAS", component_type="technology"))
    assert gas is not None
    gas.set_parameter(
        Parameter(
            attribute="VariableCost",
            coordinates=normalise_coordinates({"region": "REG1"}),
            values=(5.0, 6.0),
        ),
        check_capability=False,
    )

    with pytest.raises(UnwritableParameterError, match="VariableCost"):
        export_folder(imported.network, config, tmp_path / "out")


def test_a_coordinate_the_configuration_cannot_write_is_refused(tmp_path: Path) -> None:
    # A trade link is identified by both its regions. A configuration indexing
    # TradeRoute by one of them has nowhere to put the other, so writing it would
    # produce rows that look complete and name no destination.
    import yaml
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UnwritableCoordinateError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="trade").network

    declared = yaml.safe_load((DATA / "config.yaml").read_text(encoding="utf-8"))
    declared["TradeRoute"]["indices"] = ["REGION", "FUEL", "YEAR"]
    lossy = tmp_path / "lossy.yaml"
    lossy.write_text(yaml.safe_dump(declared), encoding="utf-8")

    with pytest.raises(UnwritableCoordinateError, match="linked_region"):
        export_folder(network, load_config(lossy), tmp_path / "out")


def test_a_network_that_does_not_validate_is_refused_before_anything_is_written(
    tmp_path: Path,
) -> None:
    # CapitalCost varies over year, so a constant loses the axis and exports as a
    # row with a blank YEAR. The check belongs before the first file is written,
    # or an invalid model leaves a half-written folder behind.
    from tz_ps_models.errors import ValueKindError
    from tz_ps_models.framework import Framework
    from tz_ps_models.parameter import Parameter, ValueKind
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.framework import OsemosysFramework
    from tz_ps_osemosys.importer import import_folder

    # The kind check reads what the framework declares, and this member's suite
    # runs with an empty registry, so without registering it the check has no
    # opinion to apply.
    Framework.register(OsemosysFramework())

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="two-region").network
    technology = next(c for c in network.components if c.component_type == "technology")
    technology.set_parameter(
        Parameter(
            attribute="CapitalCost",
            value_kind=ValueKind.CONSTANT,
            values=(42.0,),
            coordinates=(("region", "REG1"),),
        )
    )

    out = tmp_path / "out"
    with pytest.raises(ValueKindError):
        export_folder(network, config, out)
    assert not out.exists()


UTOPIA = Path(__file__).parents[3] / "tests" / "data" / "osemosys" / "utopia.txt"

# OSeMOSYS removed this in 2015 and the importer drops it, so it is the one
# parameter the round trip cannot return. Named here rather than filtered by a
# pattern, so adding a second dropped parameter has to be a deliberate edit.
DROPPED_BY_DESIGN = "TechWithCapacityNeededToMeetPeakTS"


def test_utopia_round_trips_against_an_independent_conversion(tmp_path: Path) -> None:
    """A second published model, judged the same way Atlantis is.

    Different vintage and provenance from Atlantis, and the only dataset in which
    an emission-owned parameter holds data.
    """
    from otoole import convert
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.io import import_datafile

    config_path = DATA / "osemosys-full.yaml"

    oracle = tmp_path / "oracle"
    convert(str(config_path), "datafile", "csv", str(UTOPIA), str(oracle))

    imported = import_datafile(UTOPIA, config_path, name="utopia")
    ours = export_folder(imported.network, load_config(config_path), tmp_path / "ours")

    expected = {k: v for k, v in _as_cells(oracle).items() if k[0] != DROPPED_BY_DESIGN}
    produced = _as_cells(ours)

    missing = {k: v for k, v in expected.items() if k not in produced}
    invented = {k: v for k, v in produced.items() if k not in expected}
    differing = {
        k: (expected[k], produced[k])
        for k in expected.keys() & produced.keys()
        if expected[k] != produced[k]
    }

    assert _as_sets(ours) == _as_sets(oracle)
    assert not missing, f"{len(missing)} cells lost, e.g. {list(missing)[:3]}"
    assert not invented, f"{len(invented)} cells invented, e.g. {list(invented)[:3]}"
    assert not differing, f"{len(differing)} cells changed, e.g. {list(differing.items())[:3]}"

    # The drop is real and this test would otherwise hide it: the oracle has
    # those cells and we do not.
    assert {k for k in _as_cells(oracle) if k[0] == DROPPED_BY_DESIGN}
    assert not {k for k in produced if k[0] == DROPPED_BY_DESIGN}


TRADE_STORAGE = DATA / "trade-storage"


def test_trade_and_storage_round_trip(tmp_path: Path) -> None:
    """The first round trip in which storage owns data and trade spans three regions.

    Atlantis has no trade at all and neither published model puts values on a
    storage component, so this is the only cover for both write paths.
    """
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "osemosys-full.yaml")
    imported = import_folder(TRADE_STORAGE, config, name="trade-storage")
    ours = export_folder(imported.network, config, tmp_path / "ours")

    assert _as_sets(ours) == _as_sets(TRADE_STORAGE)
    assert _as_cells(ours) == _as_cells(TRADE_STORAGE)

    # Catches one link's ends being swapped: with R2 on two links, swapping a
    # single link collides with an existing one and a route is lost. Swapping
    # *every* link is invisible here, and harmlessly so - OSeMOSYS requires the
    # trade matrix to be symmetric, so the set maps onto itself.
    routes = {
        (row["REGION"], row["_REGION"], row["FUEL"]) for row in _rows(ours / "TradeRoute.csv")
    }
    assert routes == {
        ("R1", "R2", "ELC"),
        ("R2", "R1", "ELC"),
        ("R2", "R3", "ELC"),
        ("R3", "R2", "ELC"),
    }

    # A storage-owned series and a storage-owned constant, written back into
    # different shapes of file.
    costs = _rows(ours / "CapitalCostStorage.csv")
    assert [c for c in costs[0]] == ["REGION", "STORAGE", "YEAR", "VALUE"]
    assert len(costs) == 6
    lives = _rows(ours / "OperationalLifeStorage.csv")
    assert [c for c in lives[0]] == ["REGION", "STORAGE", "VALUE"]
    assert len(lives) == 3


def test_a_three_coordinate_parameter_survives_the_round_trip(tmp_path: Path) -> None:
    # Every coordinate has to reach the right column: with three of them, a
    # mix-up still produces a plausible-looking row.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "osemosys-full.yaml")
    imported = import_folder(TRADE_STORAGE, config, name="trade-storage")
    ours = export_folder(imported.network, config, tmp_path / "ours")

    rows = _rows(ours / "TechnologyToStorage.csv")
    assert [c for c in rows[0]] == ["REGION", "TECHNOLOGY", "STORAGE", "MODE_OF_OPERATION", "VALUE"]
    assert {(r["REGION"], r["TECHNOLOGY"], r["STORAGE"], r["MODE_OF_OPERATION"]) for r in rows} == {
        ("R1", "STO_BAT", "BAT", "1"),
        ("R2", "STO_BAT", "BAT", "1"),
        ("R3", "STO_BAT", "BAT", "1"),
    }


def test_a_kind_that_contradicts_the_configuration_is_refused(tmp_path: Path) -> None:
    """The check must not depend on a framework being registered.

    A library caller has an empty framework registry, so `validate_values` finds
    nothing to contradict and the kind check does not fire. The configuration
    says whether a parameter is indexed by year, and that is enough on its own.
    """
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.network import NetworkModel
    from tz_ps_models.parameter import Parameter, ValueKind
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import KindContradictsConfigError
    from tz_ps_osemosys.exporter import export_folder

    config = load_config(DATA / "config.yaml")

    # CapitalCost is indexed by YEAR, so a constant has nowhere to put the axis
    # and would export as a row with a blank YEAR.
    network = NetworkModel(name="h", framework_name="OSeMOSYS", timesteps=("2025", "2030"))
    technology = ComponentModel(name="PWR_GAS", component_type="technology")
    technology.set_parameter(
        Parameter(
            attribute="CapitalCost",
            value_kind=ValueKind.CONSTANT,
            values=(42.0,),
            coordinates=(("region", "REG1"),),
        ),
        check_capability=False,
    )
    network.add_or_replace(technology)

    out = tmp_path / "constant"
    with pytest.raises(KindContradictsConfigError, match="CapitalCost"):
        export_folder(network, config, out)


def test_a_series_on_an_attribute_with_no_year_axis_is_refused(tmp_path: Path) -> None:
    # The mirror case, which escaped as a bare ValueError out of csv after
    # several files had already been written.
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.network import NetworkModel
    from tz_ps_models.parameter import Parameter
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import KindContradictsConfigError
    from tz_ps_osemosys.exporter import export_folder

    network = NetworkModel(name="h", framework_name="OSeMOSYS", timesteps=("2025", "2030"))
    technology = ComponentModel(name="PWR_GAS", component_type="technology")
    technology.set_parameter(
        Parameter(
            attribute="OperationalLife",
            values=(30.0, 30.0),
            coordinates=(("region", "REG1"),),
        ),
        check_capability=False,
    )
    network.add_or_replace(technology)

    with pytest.raises(KindContradictsConfigError, match="OperationalLife"):
        export_folder(network, load_config(DATA / "config.yaml"), tmp_path / "series")


def test_nothing_is_written_when_the_configuration_disagrees(tmp_path: Path) -> None:
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.network import NetworkModel
    from tz_ps_models.parameter import Parameter, ValueKind
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import KindContradictsConfigError
    from tz_ps_osemosys.exporter import export_folder

    network = NetworkModel(name="h", framework_name="OSeMOSYS", timesteps=("2025", "2030"))
    technology = ComponentModel(name="PWR_GAS", component_type="technology")
    technology.set_parameter(
        Parameter(
            attribute="CapitalCost",
            value_kind=ValueKind.CONSTANT,
            values=(42.0,),
            coordinates=(("region", "REG1"),),
        ),
        check_capability=False,
    )
    network.add_or_replace(technology)

    out = tmp_path / "out"
    with pytest.raises(KindContradictsConfigError):
        export_folder(network, load_config(DATA / "config.yaml"), out)
    assert not out.exists()


def test_a_component_no_declared_set_covers_is_refused(tmp_path: Path) -> None:
    # Every other way of losing data through this exporter raises. A component
    # whose type the configuration declares no set for is written nowhere, and a
    # re-import comes back with one fewer member.
    from tz_ps_models.component import ComponentModel
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UnwritableComponentError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="two-region").network
    network.add_or_replace(ComponentModel(name="ID", component_type="daytype"))

    with pytest.raises(UnwritableComponentError, match="daytype"):
        export_folder(network, config, tmp_path / "out")


def test_a_trade_component_holding_nothing_is_refused(tmp_path: Path) -> None:
    # A trade link has no set of its own: it exists on re-import only as a side
    # effect of its rows. One holding no parameters is written nowhere, so the
    # round trip returns a model with one fewer link and says nothing.
    from tz_ps_models.component import ComponentModel
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UnwritableComponentError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="two-region").network
    network.add_or_replace(ComponentModel(name="GHOST", component_type="trade"))

    with pytest.raises(UnwritableComponentError, match="GHOST"):
        export_folder(network, config, tmp_path / "out")


def test_a_parameter_on_the_wrong_component_type_is_refused(tmp_path: Path) -> None:
    # The placement rule says which entity owns a parameter, and the row carries
    # only the owner's name. Written from a component of another type, the value
    # comes back attached to whatever the rule says owns it.
    from tz_ps_models.component import ComponentKey
    from tz_ps_models.parameter import Parameter, ValueKind
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UnwritableParameterError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="two-region").network
    model = network.get(ComponentKey(name="MODEL", component_type="model"))
    assert model is not None
    for held in list(model.parameters_for("DiscountRate")):
        model.remove_series("DiscountRate", coordinates=held.coordinates)

    technology = next(c for c in network.components if c.component_type == "technology")
    technology.set_parameter(
        Parameter(
            attribute="DiscountRate",
            value_kind=ValueKind.CONSTANT,
            values=(0.07,),
            coordinates=(("region", "REG1"),),
        ),
        check_capability=False,
    )

    with pytest.raises(UnwritableParameterError, match="DiscountRate"):
        export_folder(network, config, tmp_path / "out")


def test_a_singleton_under_another_name_is_refused(tmp_path: Path) -> None:
    # A singleton's rows carry no name, so the import recreates it under the
    # canonical one. Any other name is written nowhere and silently replaced.
    from tz_ps_models.component import ComponentModel
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UnwritableComponentError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="two-region").network
    network.add_or_replace(ComponentModel(name="NOT_MODEL", component_type="model"))

    with pytest.raises(UnwritableComponentError, match="NOT_MODEL"):
        export_folder(network, config, tmp_path / "out")


def test_a_name_no_set_declares_is_refused(tmp_path: Path) -> None:
    # The importer refuses a row naming a member no set declares. Writing one is
    # the same fault from the other side: the export succeeds and this package's
    # own importer will not read it back.
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.parameter import Parameter
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredMemberError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="two-region").network
    link = ComponentModel(name="GHOST", component_type="trade")
    link.set_parameter(
        Parameter(
            attribute="TradeRoute",
            values=(1.0, 1.0),
            coordinates=(("region", "REG1"), ("linked_region", "REG2")),
        ),
        check_capability=False,
    )
    network.add_or_replace(link)

    with pytest.raises(UndeclaredMemberError, match="GHOST"):
        export_folder(network, config, tmp_path / "out")


def test_a_coordinate_no_set_declares_is_refused(tmp_path: Path) -> None:
    from tz_ps_models.parameter import Parameter, ValueKind
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredMemberError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="two-region").network
    technology = next(c for c in network.components if c.component_type == "technology")
    technology.set_parameter(
        Parameter(
            attribute="OperationalLife",
            value_kind=ValueKind.CONSTANT,
            values=(30.0,),
            coordinates=(("region", "GHOST"),),
        ),
        check_capability=False,
    )

    with pytest.raises(UndeclaredMemberError, match="GHOST"):
        export_folder(network, config, tmp_path / "out")


def _lossy_config(tmp_path: Path) -> Path:
    """otoole's own default shape for TradeRoute: one region, not two."""
    import yaml

    declared = yaml.safe_load((DATA / "config.yaml").read_text(encoding="utf-8"))
    declared["TradeRoute"]["indices"] = ["REGION", "FUEL", "YEAR"]
    path = tmp_path / "lossy.yaml"
    path.write_text(yaml.safe_dump(declared), encoding="utf-8")
    return path


def test_a_parameter_the_configuration_would_lose_is_refused(tmp_path: Path) -> None:
    # A declaration short of an index position is refused on the way in, so a
    # folder written under one could not be read back.
    from tz_ps_models.component import ComponentKey
    from tz_ps_models.parameter import Parameter
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import ConfigDisagreesWithRegistryError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    network = import_folder(DATA / "csv", load_config(DATA / "config.yaml"), name="n").network
    link = network.get(ComponentKey(name="ELC", component_type="trade"))
    assert link is not None
    for held in list(link.parameters_for("TradeRoute")):
        link.remove_series("TradeRoute", coordinates=held.coordinates)
    link.set_parameter(
        Parameter(attribute="TradeRoute", values=(1.0, 1.0), coordinates=(("region", "REG1"),)),
        check_capability=False,
    )

    with pytest.raises(ConfigDisagreesWithRegistryError, match="TradeRoute"):
        export_folder(network, load_config(_lossy_config(tmp_path)), tmp_path / "out")


def test_a_destination_holding_files_the_configuration_does_not_declare_is_refused(
    tmp_path: Path,
) -> None:
    # An undeclared csv anywhere under the folder, at any depth, is refused on
    # the way in. Writing into such a folder leaves the file where it is.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredFileError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="n").network
    out = tmp_path / "out"
    (out / "nested").mkdir(parents=True)
    (out / "nested" / "leftovers.csv").write_text("VALUE\nX\n", encoding="utf-8")

    with pytest.raises(UndeclaredFileError, match="leftovers"):
        export_folder(network, config, out)


def test_a_network_with_no_region_is_refused(tmp_path: Path) -> None:
    from tz_ps_models.network import NetworkModel
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingRegionError
    from tz_ps_osemosys.exporter import export_folder

    network = NetworkModel(name="regionless", framework_name="OSeMOSYS", timesteps=("2025",))

    with pytest.raises(MissingRegionError):
        export_folder(network, load_config(DATA / "config.yaml"), tmp_path / "out")


def test_a_network_with_no_years_is_refused(tmp_path: Path) -> None:
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.network import NetworkModel
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingYearError
    from tz_ps_osemosys.exporter import export_folder

    network = NetworkModel(name="yearless", framework_name="OSeMOSYS")
    network.add_or_replace(ComponentModel(name="REG1", component_type="region"))

    with pytest.raises(MissingYearError):
        export_folder(network, load_config(DATA / "config.yaml"), tmp_path / "out")


def test_a_timestep_that_is_not_a_year_is_refused(tmp_path: Path) -> None:
    # The year axis is sorted with int() on the way in, so a non-numeric timestep
    # surfaces there as a bare ValueError naming nothing.
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.network import NetworkModel
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.exporter import export_folder

    network = NetworkModel(name="lettered", framework_name="OSeMOSYS", timesteps=("y2020",))
    network.add_or_replace(ComponentModel(name="REG1", component_type="region"))

    with pytest.raises(MalformedRowError, match="y2020"):
        export_folder(network, load_config(DATA / "config.yaml"), tmp_path / "out")


@pytest.mark.parametrize("step", ["y2020", "²", "2020.0", ""])
def test_a_timestep_the_year_axis_cannot_hold_is_refused(step: str, tmp_path: Path) -> None:
    # The year axis is read back with int(), which accepts less than a
    # character-class test does: "²" is a digit to str.isdigit() and not a
    # number to int().
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.network import NetworkModel
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.exporter import export_folder

    network = NetworkModel(name="lettered", framework_name="OSeMOSYS", timesteps=(step,))
    network.add_or_replace(ComponentModel(name="REG1", component_type="region"))

    with pytest.raises(MalformedRowError):
        export_folder(network, load_config(DATA / "config.yaml"), tmp_path / "out")


def test_component_metadata_survives_the_round_trip(tmp_path: Path) -> None:
    # otoole CSVs have no column for a description, so it travels beside them.
    from tz_ps_models.component import ComponentKey
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="two-region").network
    network.add_or_replace(
        _described("PWR_GAS", "technology", description="keep me", retired=False)
    )

    out = export_folder(network, config, tmp_path / "out")

    back = import_folder(out, config, name="round-trip").network
    kept = back.get(ComponentKey(name="PWR_GAS", component_type="technology"))
    assert kept is not None
    assert kept.metadata == {"description": "keep me", "retired": False}


def test_a_folder_with_no_metadata_carries_no_sidecar(tmp_path: Path) -> None:
    # The sidecar is written only when there is something to put in it, and a
    # stale one left by an earlier export would be read back as data the network
    # no longer holds.
    from tz_ps_models.component import ComponentModel
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="two-region").network
    out = export_folder(network, config, tmp_path / "out")
    assert (out / "_metadata.json").exists() is False

    network.add_or_replace(_described("PWR_GAS", "technology", description="here"))
    export_folder(network, config, out)
    assert (out / "_metadata.json").exists()

    network.add_or_replace(ComponentModel(name="PWR_GAS", component_type="technology"))
    export_folder(network, config, out)
    assert (out / "_metadata.json").exists() is False


def test_a_sidecar_naming_a_component_no_set_declares_is_refused(tmp_path: Path) -> None:
    import json

    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredMemberError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    out = export_folder(
        import_folder(DATA / "csv", config, name="n").network, config, tmp_path / "o"
    )
    (out / "_metadata.json").write_text(
        json.dumps([{"component_type": "technology", "name": "GHOST", "metadata": {"a": 1}}]),
        encoding="utf-8",
    )

    with pytest.raises(UndeclaredMemberError, match="GHOST"):
        import_folder(out, config, name="round-trip")
