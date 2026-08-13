"""Reading an otoole CSV model into the generic representation."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from tz_ps_models.component import ComponentModel
from tz_ps_osemosys.importer import ImportResult

DATA = Path(__file__).parent / "data"


def _component(result: ImportResult, name: str, component_type: str) -> ComponentModel:
    from tz_ps_models.component import ComponentKey

    held = result.network.get(ComponentKey(name=name, component_type=component_type))
    assert held is not None, f"no {component_type} named {name}"
    return held


@pytest.fixture
def imported() -> ImportResult:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.importer import import_folder

    return import_folder(DATA / "csv", load_config(DATA / "config.yaml"), name="two-region")


def test_the_networks_timesteps_are_the_models_years(imported: ImportResult) -> None:
    assert imported.network.timesteps == ("2025", "2030")


def test_every_set_member_becomes_a_component(imported: ImportResult) -> None:
    types = {c.component_type for c in imported.network.components}
    names = {c.name for c in imported.network.components}
    assert "technology" in types
    assert {"PWR_GAS", "PWR_SOL"} <= names
    assert {"REG1", "REG2"} <= names


def test_two_regions_hold_their_own_values_for_one_technology(imported: ImportResult) -> None:
    gas = _component(imported, "PWR_GAS", "technology")
    costs = gas.parameters_for("CapitalCost")

    # Two regions, same technology and attribute: two parameters, not one
    # overwriting the other.
    assert {dict(p.coordinates)["region"] for p in costs} == {"REG1", "REG2"}
    by_region = {dict(p.coordinates)["region"]: p.values for p in costs}
    assert by_region["REG1"] == (1000.0, 900.0)
    assert by_region["REG2"] == (1200.0, 1000.0)


def test_a_value_pinned_by_two_coordinates_varies_over_year(imported: ImportResult) -> None:
    solar = _component(imported, "PWR_SOL", "technology")
    factors = solar.parameters_for("CapacityFactor")

    assert {tuple(sorted(dict(p.coordinates).items())) for p in factors} == {
        (("region", "REG1"), ("timeslice", "DAY")),
        (("region", "REG1"), ("timeslice", "NIGHT")),
    }
    night = next(p for p in factors if dict(p.coordinates)["timeslice"] == "NIGHT")
    assert night.values == (0.0, 0.0)


def test_a_parameter_with_no_year_axis_is_held_as_a_constant(imported: ImportResult) -> None:
    from tz_ps_models.parameter import ValueKind

    gas = _component(imported, "PWR_GAS", "technology")
    life = gas.parameters_for("OperationalLife")

    assert all(p.value_kind is ValueKind.CONSTANT for p in life)
    assert all(p.values == (30.0,) for p in life)


def test_data_belonging_to_no_entity_lands_on_a_singleton(imported: ImportResult) -> None:
    time_definition = _component(imported, "TIME_DEFINITION", "time_definition")
    assert len(time_definition.parameters_for("YearSplit")) == 2

    model = _component(imported, "MODEL", "model")
    assert len(model.parameters_for("DiscountRate")) == 2

    # Exactly one of each, however many parameters land on them.
    assert sum(1 for c in imported.network.components if c.component_type == "model") == 1


def test_the_imported_network_validates(imported: ImportResult) -> None:
    # Every series must hold one value per year and every constant exactly one.
    imported.network.validate_values()


def test_a_mathprog_datafile_imports_the_same_as_its_csv_form() -> None:
    # Published OSeMOSYS models are distributed as a single MathProg datafile
    # rather than a CSV folder, so this is the entry point for a model obtained
    # from outside the platform.
    from tz_ps_osemosys.io import import_datafile

    result = import_datafile(
        DATA / "two-region.txt", DATA / "config.yaml", name="two-region-datafile"
    )

    assert result.network.timesteps == ("2025", "2030")
    gas = _component(result, "PWR_GAS", "technology")
    by_region = {dict(p.coordinates)["region"]: p.values for p in gas.parameters_for("CapitalCost")}
    assert by_region["REG1"] == (1000.0, 900.0)
    assert by_region["REG2"] == (1200.0, 1000.0)

    solar = _component(result, "PWR_SOL", "technology")
    assert len(solar.parameters_for("CapacityFactor")) == 2

    result.network.validate_values()


def test_a_trade_route_keeps_both_of_its_regions(imported: ImportResult) -> None:
    # OSeMOSYS indexes TradeRoute by region twice - a from/to pair drawn from one
    # set. Keyed by set name alone the second would overwrite the first and half
    # of every link would be lost.
    trade = _component(imported, "ELC", "trade")
    routes = trade.parameters_for("TradeRoute")

    ends = {(dict(p.coordinates)["region"], dict(p.coordinates)["linked_region"]) for p in routes}
    assert ends == {("REG1", "REG2"), ("REG2", "REG1")}

    # Direction rides on which key holds which value: a link is one-way in
    # OSeMOSYS and must be declared both ways to trade in both.
    assert len(routes) == 2
    assert all(p.values == (1.0, 1.0) for p in routes)


def test_trade_survives_the_datafile_path_too() -> None:
    # The CSV path reads a _REGION column that already exists. This proves the
    # pair survives conversion from the published form, where OSeMOSYS names
    # only one region set.
    from tz_ps_osemosys.io import import_datafile

    result = import_datafile(DATA / "two-region.txt", DATA / "config.yaml", name="trade")
    trade = _component(result, "ELC", "trade")

    ends = {
        (dict(p.coordinates)["region"], dict(p.coordinates)["linked_region"])
        for p in trade.parameters_for("TradeRoute")
    }
    assert ends == {("REG1", "REG2"), ("REG2", "REG1")}


ATLANTIS = Path(__file__).parents[3] / "tests" / "data" / "osemosys" / "Atlantis_BAU.txt"


def test_the_atlantis_reference_model_imports() -> None:
    # A real published model: 27 years, six timeslices, and the transposed
    # block syntax a hand-written datafile uses.
    from tz_ps_models.framework import Framework
    from tz_ps_osemosys.framework import OsemosysFramework
    from tz_ps_osemosys.io import import_datafile

    Framework.register(OsemosysFramework())
    result = import_datafile(ATLANTIS, DATA / "osemosys-full.yaml", name="atlantis")

    assert len(result.network.timesteps) == 27
    assert result.report.regions == ["Atlantis_00A"]

    # Every distinct (parameter, non-year index) combination the source states is
    # held as one parameter. 305 is counted from the source itself rather than
    # from what we produced - see test_atlantis_holds_every_group_the_source_states.
    assert result.report.parameter_count == 305
    result.network.validate_values()

    # CapacityFactor is indexed by region, technology, timeslice and year, so a
    # technology holds one series per (region, timeslice) pair, not one in total.
    csp = _component(result, "CSP", "technology")
    factors = csp.parameters_for("CapacityFactor")
    assert len(factors) == 6
    assert all(len(p.values) == 27 for p in factors)


def test_atlantis_holds_every_group_the_source_states() -> None:
    """Losslessness at the import boundary, counted from the source.

    otoole converts the datafile independently of our importer, and each
    parameter's distinct non-year index combinations are counted directly. The
    network must hold exactly that many parameters: one per combination, none
    dropped and none invented.

    This counts groups, not values - that a group holds the *right* values is
    what the round-trip proves.
    """
    import csv as csv_module
    import tempfile

    from otoole import convert
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.io import import_datafile

    config_path = DATA / "osemosys-full.yaml"
    config = load_config(config_path)

    with tempfile.TemporaryDirectory() as workspace:
        csv_dir = Path(workspace) / "csv"
        convert(str(config_path), "datafile", "csv", str(ATLANTIS), str(csv_dir))
        stated = 0
        for name in config.parameters:
            path = csv_dir / f"{name}.csv"
            if not path.exists():
                continue
            with path.open(newline="") as handle:
                rows = list(csv_module.DictReader(handle))
            if not rows:
                continue
            keys = [c for c in rows[0] if c not in ("VALUE", "YEAR")]
            stated += len({tuple(row[key] for key in keys) for row in rows})

    imported = import_datafile(ATLANTIS, config_path, name="atlantis")
    assert imported.report.parameter_count == stated


def test_a_model_declaring_no_region_is_refused(tmp_path: Path) -> None:
    # Almost every parameter is region-indexed and the region is read from each
    # row rather than inferred, so a region-less model would import looking clean
    # while its rows named regions the network never declared.
    import shutil

    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingRegionError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = tmp_path / "csv"
    shutil.copytree(DATA / "csv", csv_dir)
    (csv_dir / "REGION.csv").write_text("VALUE\n")

    with pytest.raises(MissingRegionError, match="REGION"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="regionless")


def test_reopening_a_saved_network_finds_the_same_singletons(imported: ImportResult) -> None:
    from tz_ps_models.network import NetworkModel

    reloaded = NetworkModel.model_validate(imported.network.model_dump())

    for component_type in ("model", "time_definition"):
        held = [c for c in reloaded.components if c.component_type == component_type]
        assert len(held) == 1, f"{len(held)} {component_type} components after a reload"

    # And the parameters that landed on them came back too.
    time_definition = _component_of(reloaded, "TIME_DEFINITION", "time_definition")
    assert time_definition.parameters_for("YearSplit")


def _component_of(network: object, name: str, component_type: str) -> ComponentModel:
    from tz_ps_models.component import ComponentKey
    from tz_ps_models.network import NetworkModel

    assert isinstance(network, NetworkModel)
    held = network.get(ComponentKey(name=name, component_type=component_type))
    assert held is not None, f"no {component_type} named {name}"
    return held


def test_a_model_declaring_no_years_is_refused(tmp_path: Path) -> None:
    # Without years every series is built empty, and an empty series means "no
    # series", so the model would import reporting success having silently
    # dropped every value that varies over time.
    import shutil

    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingYearError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = tmp_path / "csv"
    shutil.copytree(DATA / "csv", csv_dir)
    (csv_dir / "YEAR.csv").write_text("VALUE\n")

    with pytest.raises(MissingYearError, match="YEAR"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="yearless")


def test_the_report_counts_what_was_actually_held(imported: ImportResult) -> None:
    # The report is the only signal a caller has that an import was lossless, so
    # it must count parameters that were kept, not calls that were attempted.
    held = sum(len(component.parameters) for component in imported.network.components)
    assert imported.report.parameter_count == held


def _fixture_copy(tmp_path: Path) -> Path:
    import shutil

    csv_dir = tmp_path / "csv"
    shutil.copytree(DATA / "csv", csv_dir)
    return csv_dir


def test_a_row_naming_a_year_the_model_does_not_declare_is_refused(tmp_path: Path) -> None:
    # The series is built by walking the declared years, so a row for any other
    # year is read and then never looked at again.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredMemberError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    with (csv_dir / "CapitalCost.csv").open("a") as handle:
        handle.write("REG1,PWR_GAS,2035,42\n")

    with pytest.raises(UndeclaredMemberError, match="2035"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="stray-year")


def test_two_rows_for_the_same_slot_are_refused(tmp_path: Path) -> None:
    # Last-wins would report success while holding a number the source states
    # twice with different values.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import DuplicateRowError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    with (csv_dir / "CapitalCost.csv").open("a") as handle:
        handle.write("REG1,PWR_GAS,2025,999999\n")

    with pytest.raises(DuplicateRowError, match="CapitalCost"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="duplicate")


def test_a_csv_the_configuration_does_not_declare_is_refused(tmp_path: Path) -> None:
    # A real otoole export carries far more files than a trimmed configuration
    # names; reading only what the configuration lists drops the rest in silence.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredFileError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "ResidualCapacity.csv").write_text(
        "REGION,TECHNOLOGY,YEAR,VALUE\nREG1,PWR_GAS,2025,5\n"
    )

    with pytest.raises(UndeclaredFileError, match="ResidualCapacity"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="extra-file")


def test_a_year_a_sparse_source_omits_takes_the_declared_default(tmp_path: Path) -> None:
    # The shape of a real OSeMOSYS file: a default, and only the years that
    # differ from it.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "CapacityFactor.csv").write_text(
        "REGION,TECHNOLOGY,TIMESLICE,YEAR,VALUE\nREG1,PWR_SOL,DAY,2025,0.65\n"
    )
    config = load_config(DATA / "config.yaml")
    assert config.parameters["CapacityFactor"].default == 1.0

    imported = import_folder(csv_dir, config, name="sparse")
    solar = _component(imported, "PWR_SOL", "technology")
    held = solar.parameters_for("CapacityFactor")

    assert len(held) == 1
    # 2025 as stated, 2030 from the default - a series must hold one value per
    # year, so the years a sparse source omits are filled rather than left short.
    assert held[0].values == (0.65, 1.0)


@pytest.mark.parametrize(
    ("file", "row"),
    [
        ("CapitalCost.csv", "REG9,PWR_GAS,2025,7777\n"),
        ("YearSplit.csv", "MIDNIGHT,2025,0.9\n"),
        ("TradeRoute.csv", "REG1,REG7,ELC,2025,1\n"),
    ],
)
def test_a_coordinate_naming_an_undeclared_member_is_refused(
    tmp_path: Path, file: str, row: str
) -> None:
    # A row naming an undeclared *component* is refused elsewhere. This is the
    # other half: a row whose region, timeslice or linked region no set declares.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredMemberError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    with (csv_dir / file).open("a") as handle:
        handle.write(row)

    with pytest.raises(UndeclaredMemberError):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="stray-member")


def test_data_in_a_subdirectory_is_not_ignored(tmp_path: Path) -> None:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredFileError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    nested = csv_dir / "extra"
    nested.mkdir()
    (nested / "ResidualCapacity.csv").write_text(
        "REGION,TECHNOLOGY,YEAR,VALUE\nREG1,PWR_GAS,2025,5\n"
    )

    with pytest.raises(UndeclaredFileError, match="ResidualCapacity"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="nested")


def test_a_declared_set_with_no_file_is_refused(tmp_path: Path) -> None:
    # The complement of refusing an undeclared file: a set the configuration
    # declares but the folder omits silently empties, and the export then writes
    # a model whose parameters reference members no set declares.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingSetError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "TIMESLICE.csv").unlink()

    with pytest.raises(MissingSetError, match="TIMESLICE"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="no-timeslice")


@pytest.mark.parametrize(
    ("body", "match"),
    [
        ("REGION,TECHNOLOGY,VALUE\nREG1,PWR_GAS\n", "OperationalLife"),
        ("REGION,TECHNOLOGY,VALUE\nREG1,PWR_GAS,\n", "OperationalLife"),
        ("REGION,TECH,VALUE\nREG1,PWR_GAS,30\n", "TECHNOLOGY"),
    ],
)
def test_a_malformed_row_is_reported_as_this_packages_error(
    tmp_path: Path, body: str, match: str
) -> None:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "OperationalLife.csv").write_text(body)

    with pytest.raises(MalformedRowError, match=match):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="malformed")


def test_a_trade_row_naming_an_undeclared_commodity_is_refused(tmp_path: Path) -> None:
    # A trade component is created when a row first needs it, so without checking
    # the name against the set that declares it, a typo makes a second link.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredMemberError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "TradeRoute.csv").write_text(
        "REGION,_REGION,FUEL,YEAR,VALUE\nREG1,REG2,ELCC,2025,1\nREG1,REG2,ELCC,2030,1\n"
    )

    with pytest.raises(UndeclaredMemberError, match="ELCC"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="typo")


def test_an_empty_set_is_fine_until_something_names_a_member_of_it(
    tmp_path: Path,
) -> None:
    # A model with no storage declares STORAGE empty, which is legitimate. What
    # is not is a parameter naming a member of it.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredMemberError
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "FUEL.csv").write_text("VALUE\n")
    (csv_dir / "TradeRoute.csv").unlink(missing_ok=True)

    # No commodity, and nothing naming one: fine.
    import_folder(csv_dir, config, name="no-fuel")

    (csv_dir / "TradeRoute.csv").write_text(
        "REGION,_REGION,FUEL,YEAR,VALUE\nREG1,REG2,ELC,2025,1\nREG1,REG2,ELC,2030,1\n"
    )
    with pytest.raises(UndeclaredMemberError, match="ELC"):
        import_folder(csv_dir, config, name="fuel-named")


def test_a_datafile_that_cannot_be_read_fails_as_this_packages_error(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Reading a model file is otoole's job, so its failures arrived as amply and
    # pyparsing exceptions naming nothing a caller could act on - and a truncated
    # file printed the whole model to stdout on the way out.
    from tz_ps_osemosys.errors import UnreadableDatafileError
    from tz_ps_osemosys.io import import_datafile

    source = (DATA / "two-region.txt").read_text()
    truncated = tmp_path / "truncated.txt"
    truncated.write_text(source[: source.index("param CapacityFactor") + 60])

    with pytest.raises(UnreadableDatafileError, match="truncated.txt"):
        import_datafile(truncated, DATA / "config.yaml", name="truncated")

    printed = capsys.readouterr()
    assert "set REGION" not in printed.out, "the model file was printed to stdout"


def test_a_datafile_that_is_not_there_fails_as_this_packages_error(tmp_path: Path) -> None:
    from tz_ps_osemosys.errors import UnreadableDatafileError
    from tz_ps_osemosys.io import import_datafile

    with pytest.raises(UnreadableDatafileError, match="absent.txt"):
        import_datafile(tmp_path / "absent.txt", DATA / "config.yaml", name="absent")


def test_a_lossy_declaration_is_refused_only_when_it_would_lose_something(
    tmp_path: Path,
) -> None:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import ConfigDisagreesWithRegistryError
    from tz_ps_osemosys.importer import import_folder

    lossy = tmp_path / "config.yaml"
    lossy.write_text(
        (DATA / "config.yaml")
        .read_text()
        .replace("    indices: [REGION, _REGION, FUEL, YEAR]", "    indices: [REGION, FUEL, YEAR]")
    )
    config = load_config(lossy)
    csv_dir = _fixture_copy(tmp_path)

    # No trade stated: the declaration cannot lose what is not there.
    (csv_dir / "TradeRoute.csv").write_text("REGION,FUEL,YEAR,VALUE\n")
    import_folder(csv_dir, config, name="no-trade")

    # State one, and the missing index position is now real data loss.
    (csv_dir / "TradeRoute.csv").write_text(
        "REGION,FUEL,YEAR,VALUE\nREG1,ELC,2025,1\nREG1,ELC,2030,1\n"
    )
    with pytest.raises(ConfigDisagreesWithRegistryError, match="TradeRoute"):
        import_folder(csv_dir, config, name="trade")


def test_a_file_saved_by_a_spreadsheet_is_read(tmp_path: Path) -> None:
    # Excel writes UTF-8 with a byte-order mark, which lands in the first column
    # name - so the first column reads as absent while the row visibly has it.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    for name in ("REGION.csv", "CapitalCost.csv"):
        path = csv_dir / name
        # As bytes: the mark is a utf-8 artefact, and writing it as text asks the
        # platform's default encoding to represent it, which cp1252 cannot.
        path.write_bytes(b"\xef\xbb\xbf" + path.read_bytes())

    imported = import_folder(csv_dir, load_config(DATA / "config.yaml"), name="excel")
    assert imported.report.regions == ["REG1", "REG2"]


def test_a_value_that_is_not_a_number_is_reported_as_this_packages_error(
    tmp_path: Path,
) -> None:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "OperationalLife.csv").write_text("REGION,TECHNOLOGY,VALUE\nREG1,PWR_GAS,NA\n")

    with pytest.raises(MalformedRowError, match="NA"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="not-a-number")


def test_a_missing_set_file_says_the_file_is_missing(tmp_path: Path) -> None:
    # Deleting REGION.csv and emptying it are different faults; only one is
    # fixed by adding a member.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingSetError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "REGION.csv").unlink()

    with pytest.raises(MissingSetError, match="REGION"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="no-region-file")


def test_a_row_with_more_cells_than_its_header_is_refused(tmp_path: Path) -> None:
    # The surplus lands under a None key, so the row parses and the extra value
    # is simply never looked at - a column of real data read by nobody.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "OperationalLife.csv").write_text(
        "REGION,TECHNOLOGY,VALUE\nREG1,PWR_GAS,30,SURPLUS\n"
    )

    with pytest.raises(MalformedRowError, match="more cells"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="surplus")


def test_a_column_the_configuration_does_not_declare_is_refused(tmp_path: Path) -> None:
    # An extra named column reads as a dimension this model does not have. Every
    # row still parses, so the import reports success while every value the
    # column distinguished has been collapsed onto one slot.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    path = csv_dir / "OperationalLife.csv"
    head, *rows = path.read_text(encoding="utf-8").splitlines()
    path.write_text(
        "\n".join([head + ",SCENARIO"] + [f"{row},high" for row in rows]) + "\n",
        encoding="utf-8",
    )

    with pytest.raises(MalformedRowError, match="SCENARIO"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="surplus")


def test_a_parameter_the_current_model_no_longer_has_is_dropped(tmp_path: Path) -> None:
    """A published datafile can carry a parameter OSeMOSYS itself has removed.

    TechWithCapacityNeededToMeetPeakTS was taken out of the model in 2015 because
    it silently caused CapacityFactor to be ignored; what survives in older files
    is an unused declaration. The solver that reads such a file ignores it, so it
    is dropped rather than refused - and named in the report, because a drop
    nobody is told about is the loss this package exists to prevent.
    """
    import yaml
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "TechWithCapacityNeededToMeetPeakTS.csv").write_text(
        "REGION,TECHNOLOGY,VALUE\nREG1,PWR_GAS,1\n", encoding="utf-8"
    )
    declared = yaml.safe_load((DATA / "config.yaml").read_text(encoding="utf-8"))
    declared["TechWithCapacityNeededToMeetPeakTS"] = {
        "indices": ["REGION", "TECHNOLOGY"],
        "type": "param",
        "dtype": "float",
        "default": 0,
    }
    config_path = tmp_path / "with-deprecated.yaml"
    config_path.write_text(yaml.safe_dump(declared), encoding="utf-8")

    imported = import_folder(csv_dir, load_config(config_path), name="deprecated")

    assert imported.report.unrecognised_parameters == ["TechWithCapacityNeededToMeetPeakTS"]
    gas = _component(imported, "PWR_GAS", "technology")
    assert not gas.parameters_for("TechWithCapacityNeededToMeetPeakTS")
    # The rest of the model is unaffected by the one that was dropped.
    assert {dict(p.coordinates)["region"] for p in gas.parameters_for("CapitalCost")} == {
        "REG1",
        "REG2",
    }


UTOPIA = Path(__file__).parents[3] / "tests" / "data" / "osemosys" / "utopia.txt"


def test_the_utopia_reference_model_imports() -> None:
    """A second published model, of a different vintage and provenance.

    UTOPIA is the OSeMOSYS training case study. It matters here for one thing
    Atlantis does not have: EmissionsPenalty is owned by the emission entity, so
    this is the only dataset under which an `impact` component holds data.
    """
    from tz_ps_models.framework import Framework
    from tz_ps_osemosys.framework import OsemosysFramework
    from tz_ps_osemosys.io import import_datafile

    Framework.register(OsemosysFramework())
    result = import_datafile(UTOPIA, DATA / "osemosys-full.yaml", name="utopia")

    assert len(result.network.timesteps) == 21
    assert result.report.regions == ["UTOPIA"]
    result.network.validate_values()

    # The parameter OSeMOSYS removed in 2015: read, dropped, and reported.
    assert result.report.unrecognised_parameters == ["TechWithCapacityNeededToMeetPeakTS"]

    penalty = _component(result, "CO2", "impact")
    values = penalty.parameters_for("EmissionsPenalty")
    assert len(values) == 1
    assert len(values[0].values) == 21


def test_utopia_holds_an_emission_owned_parameter_and_atlantis_does_not() -> None:
    # Between them they still reach only five of the registry's eight owning
    # entities; storage and trade are what the trade-storage fixture adds.
    from tz_ps_osemosys.io import import_datafile

    def owners(path: Path, name: str) -> set[str]:
        result = import_datafile(path, DATA / "osemosys-full.yaml", name=name)
        return {
            component.component_type
            for component in result.network.components
            if any(component.parameters)
        }

    atlantis, utopia = owners(ATLANTIS, "a"), owners(UTOPIA, "u")

    assert "impact" in utopia - atlantis
    assert {"technology", "commodity", "model", "time_definition"} <= atlantis & utopia


TRADE_STORAGE = DATA / "trade-storage"


@pytest.fixture
def trade_storage() -> ImportResult:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.importer import import_folder

    return import_folder(
        TRADE_STORAGE, load_config(DATA / "osemosys-full.yaml"), name="trade-storage"
    )


def test_a_storage_holds_its_own_parameters(trade_storage: ImportResult) -> None:
    """Storage as a parameter owner, which no published fixture here exercises.

    Atlantis and UTOPIA both declare a STORAGE set, but the only storage-related
    values they carry are TechnologyToStorage and TechnologyFromStorage - owned by
    the technology. Nothing had ever landed on a storage component.
    """
    from tz_ps_models.parameter import ValueKind

    battery = _component(trade_storage, "BAT", "storage")

    assert {p.attribute for p in battery.parameters} == {
        "CapitalCostStorage",
        "MinStorageCharge",
        "OperationalLifeStorage",
        "ResidualStorageCapacity",
        "StorageLevelStart",
        "StorageMaxChargeRate",
        "StorageMaxDischargeRate",
    }

    # One storage, three regions: the region is a coordinate, so the values do not
    # collide the way they would if the attribute alone identified a parameter.
    costs = battery.parameters_for("CapitalCostStorage")
    assert {dict(p.coordinates)["region"] for p in costs} == {"R1", "R2", "R3"}
    assert {dict(p.coordinates)["region"]: p.values for p in costs}["R1"] == (900.0, 800.0)

    # Both kinds land on the same component: a cost per year, a life that does not vary.
    life = battery.parameters_for("OperationalLifeStorage")
    assert all(p.value_kind is ValueKind.CONSTANT for p in life)
    assert all(p.value_kind is ValueKind.SERIES for p in costs)


def test_a_trade_component_holds_every_link_across_three_regions(
    trade_storage: ImportResult,
) -> None:
    # Three regions with R2 in the middle: R1<->R2 and R2<->R3 both exist, R1<->R3
    # does not. One commodity, so all four directed links land on one component and
    # stay distinct only because both regions are coordinates.
    link = _component(trade_storage, "ELC", "trade")
    routes = link.parameters_for("TradeRoute")

    ends = {(dict(p.coordinates)["region"], dict(p.coordinates)["linked_region"]) for p in routes}
    assert ends == {("R1", "R2"), ("R2", "R1"), ("R2", "R3"), ("R3", "R2")}
    assert len(routes) == 4
    assert ("R1", "R3") not in ends


def test_a_parameter_can_be_pinned_by_three_coordinates(trade_storage: ImportResult) -> None:
    # TechnologyToStorage is indexed by region, technology, storage and mode. The
    # technology names the component and there is no year axis, so three
    # coordinates remain - one more than any parameter in the two-region fixture.
    charger = _component(trade_storage, "STO_BAT", "technology")
    to_storage = charger.parameters_for("TechnologyToStorage")

    assert len(to_storage) == 3
    assert all(
        sorted(dict(p.coordinates)) == ["mode_of_operation", "region", "storage"]
        for p in to_storage
    )
    by_region = {dict(p.coordinates)["region"]: p for p in to_storage}
    assert dict(by_region["R2"].coordinates)["mode_of_operation"] == "1"


def test_the_trade_and_storage_model_reads_the_same_from_its_published_form() -> None:
    # The datafile is generated from the CSVs by otoole, so a difference here is
    # ours rather than the fixture's.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.importer import import_folder
    from tz_ps_osemosys.io import import_datafile

    from_file = import_datafile(
        DATA / "trade-storage.txt", DATA / "osemosys-full.yaml", name="datafile"
    )
    from_csv = import_folder(TRADE_STORAGE, load_config(DATA / "osemosys-full.yaml"), name="csv")

    def held(result: ImportResult) -> set[tuple[Any, ...]]:
        return {
            (c.component_type, c.name, p.attribute, tuple(sorted(p.coordinates)), p.values)
            for c in result.network.components
            for p in c.parameters
        }

    assert held(from_file) == held(from_csv)
    from_file.network.validate_values()


def test_a_repeated_header_column_is_refused(tmp_path: Path) -> None:
    # csv.DictReader keeps the last cell of a repeated header and discards the
    # rest, so this corrupts rather than loses: the first region's values are
    # filed under the second's name and the import reports success.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "CapitalCost.csv").write_text(
        "REGION,REGION,TECHNOLOGY,YEAR,VALUE\n"
        "REG1,REG2,PWR_GAS,2025,1000\nREG1,REG2,PWR_GAS,2030,900\n",
        encoding="utf-8",
    )

    with pytest.raises(MalformedRowError, match="REGION"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="dup")


def test_a_set_file_with_the_wrong_header_is_reported_as_this_packages_error(
    tmp_path: Path,
) -> None:
    # Parameter files already say which file and column; a set file raised a bare
    # KeyError naming only 'VALUE'.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "TIMESLICE.csv").write_text("TIMESLICE\nDAY\nNIGHT\n", encoding="utf-8")

    with pytest.raises(MalformedRowError, match="TIMESLICE"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="badset")


def test_dropping_a_parameter_says_how_much_was_dropped(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # The report names what was dropped but not how much, so a caller who reads
    # it still cannot tell one stale row from fifty thousand.
    import logging

    import yaml
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "TechWithCapacityNeededToMeetPeakTS.csv").write_text(
        "REGION,TECHNOLOGY,VALUE\nREG1,PWR_GAS,1\nREG2,PWR_GAS,1\n", encoding="utf-8"
    )
    declared = yaml.safe_load((DATA / "config.yaml").read_text(encoding="utf-8"))
    declared["TechWithCapacityNeededToMeetPeakTS"] = {
        "indices": ["REGION", "TECHNOLOGY"],
        "type": "param",
        "dtype": "float",
        "default": 0,
    }
    config_path = tmp_path / "with-deprecated.yaml"
    config_path.write_text(yaml.safe_dump(declared), encoding="utf-8")

    with caplog.at_level(logging.WARNING, logger="tz_ps_osemosys.importer"):
        import_folder(csv_dir, load_config(config_path), name="loud")

    assert "TechWithCapacityNeededToMeetPeakTS" in caplog.text
    assert "2" in caplog.text


def test_a_set_file_with_a_column_the_model_does_not_declare_is_refused(tmp_path: Path) -> None:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "TIMESLICE.csv").write_text(
        "VALUE,DESCRIPTION\nDAY,daytime\nNIGHT,after dark\n", encoding="utf-8"
    )

    with pytest.raises(MalformedRowError, match="DESCRIPTION"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="surplus-set")


def test_an_unreadable_datafile_says_which_record_the_parser_objected_to(
    tmp_path: Path,
) -> None:
    # The parser names the offending record on stdout and nothing else does, so
    # discarding it leaves the caller an error naming only the file - useless in
    # a model of several megabytes.
    from tz_ps_osemosys.errors import UnreadableDatafileError
    from tz_ps_osemosys.io import import_datafile

    # A real model, cut deep enough that the parser prints more than the error
    # keeps: the offending record is in the tail and absent from the head, so
    # slicing the wrong end would return the top of the file instead.
    source = ATLANTIS.read_text(encoding="utf-8", errors="replace")
    truncated = tmp_path / "truncated.txt"
    truncated.write_text(
        source[: source.index("param TotalAnnualMaxCapacity") + 60], encoding="utf-8"
    )

    with pytest.raises(UnreadableDatafileError) as raised:
        import_datafile(truncated, DATA / "osemosys-full.yaml", name="truncated")

    assert "TotalAnnualMaxCapacity" in str(raised.value)


def test_a_declared_name_in_a_subdirectory_is_refused(tmp_path: Path) -> None:
    # Only the top level is read, so a nested file is data nobody would look at.
    # Testing the name alone let one whose name happens to be declared pass.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import UndeclaredFileError
    from tz_ps_osemosys.importer import import_folder

    csv_dir = _fixture_copy(tmp_path)
    (csv_dir / "extra").mkdir()
    (csv_dir / "extra" / "CapitalCost.csv").write_text(
        "REGION,TECHNOLOGY,YEAR,VALUE\n", encoding="utf-8"
    )

    with pytest.raises(UndeclaredFileError, match="extra"):
        import_folder(csv_dir, load_config(DATA / "config.yaml"), name="n")


@pytest.mark.parametrize(
    "record,fault",
    [
        pytest.param(
            {"component_type": "technology", "name": "PWR_GAS", "metadata": {"name": "RENAMED"}},
            "name",
            id="metadata renaming its own component",
        ),
        pytest.param(
            {
                "component_type": "technology",
                "name": "PWR_GAS",
                "metadata": {"component_type": "commodity"},
            },
            "component_type",
            id="metadata retyping its own component",
        ),
        pytest.param(
            {"component_type": "technology", "name": "PWR_GAS", "metadata": {"depth": [1, 2]}},
            "depth",
            id="a metadata value no component can hold",
        ),
        pytest.param(
            {"component_type": "technology", "name": "PWR_GAS"},
            "metadata",
            id="a record missing a required field",
        ),
        pytest.param(
            {"component_type": "technology", "name": "PWR_GAS", "metadata": {}, "extra": 1},
            "extra",
            id="a record carrying a field the format has no meaning for",
        ),
    ],
)
def test_a_malformed_metadata_record_is_refused(
    record: dict[str, object], fault: str, tmp_path: Path
) -> None:
    import json

    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="n").network
    out = export_folder(network, config, tmp_path / "out")
    (out / "_metadata.json").write_text(json.dumps([record]), encoding="utf-8")

    with pytest.raises(MalformedRowError, match=fault):
        import_folder(out, config, name="round-trip")


def test_two_metadata_records_for_one_component_are_refused(tmp_path: Path) -> None:
    # Neither record is more right than the other, and the second silently won.
    import json

    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedRowError
    from tz_ps_osemosys.exporter import export_folder
    from tz_ps_osemosys.importer import import_folder

    config = load_config(DATA / "config.yaml")
    network = import_folder(DATA / "csv", config, name="n").network
    out = export_folder(network, config, tmp_path / "out")
    (out / "_metadata.json").write_text(
        json.dumps(
            [
                {"component_type": "technology", "name": "PWR_GAS", "metadata": {"a": "1"}},
                {"component_type": "technology", "name": "PWR_GAS", "metadata": {"a": "2"}},
            ]
        ),
        encoding="utf-8",
    )

    with pytest.raises(MalformedRowError, match="PWR_GAS"):
        import_folder(out, config, name="round-trip")
