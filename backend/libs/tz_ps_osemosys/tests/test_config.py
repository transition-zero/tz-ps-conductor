"""Reading an otoole configuration, and refusing one the model cannot represent."""

from __future__ import annotations

from pathlib import Path

import pytest

DATA = Path(__file__).parent / "data"


def test_a_configuration_gives_each_parameters_index_sets_and_default() -> None:
    from tz_ps_osemosys.config import load_config

    config = load_config(DATA / "config.yaml")

    assert config.parameters["CapitalCost"].indices == ("REGION", "TECHNOLOGY", "YEAR")
    assert config.parameters["CapitalCost"].default == 0.0
    assert config.parameters["OperationalLife"].default == 1.0
    assert "REGION" in config.sets


def test_a_configuration_repeating_an_index_set_is_refused(tmp_path: Path) -> None:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import RepeatedIndexSetError

    config = tmp_path / "config.yaml"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        "FUEL: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "TradeRoute:\n"
        "    indices: [REGION, REGION, FUEL, YEAR]\n"
        "    type: param\n"
        "    dtype: float\n"
        "    default: 0\n"
    )

    with pytest.raises(RepeatedIndexSetError, match="REGION"):
        load_config(config)


def test_a_configuration_that_drops_an_index_position_is_deferred_to_the_data(
    tmp_path: Path,
) -> None:
    # The configuration shipped with OSeMOSYS's own single-region example - and
    # the one `otoole setup config` writes - declares TradeRoute this way. It
    # loses a link's other end only if the model states any trade, so the
    # configuration records it and the importer decides.
    from tz_ps_osemosys.config import load_config

    config = tmp_path / "config.yaml"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        "FUEL: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "TradeRoute:\n"
        "    indices: [REGION, FUEL, YEAR]\n"
        "    type: param\n"
        "    dtype: float\n"
        "    default: 0\n"
    )

    loaded = load_config(config)
    assert loaded.lossy_parameters == frozenset({"TradeRoute"})


def test_a_parameter_the_registry_does_not_model_is_left_to_the_caller(
    tmp_path: Path,
) -> None:
    from tz_ps_osemosys.config import load_config

    config = tmp_path / "config.yaml"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "LocalExtension:\n"
        "    indices: [REGION]\n"
        "    type: param\n"
        "    dtype: float\n"
        "    default: 0\n"
    )

    assert load_config(config).parameters["LocalExtension"].indices == ("REGION",)


def test_a_configuration_naming_a_different_index_set_is_refused(tmp_path: Path) -> None:
    # Same number of positions, one of them a different set: the values would be
    # read into a coordinate the parameter does not have. Order is deliberately
    # not compared - otoole's own configuration orders CapacityFactor as
    # region, technology, timeslice, year while the registry records
    # region, technology, year, timeslice, and both are correct. The
    # configuration is authoritative for order; the registry for which sets.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import ConfigDisagreesWithRegistryError

    config = tmp_path / "config.yaml"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        "TECHNOLOGY: {dtype: str, type: set}\n"
        "DAYTYPE: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "CapacityFactor:\n"
        "    indices: [REGION, TECHNOLOGY, DAYTYPE, YEAR]\n"
        "    type: param\n"
        "    dtype: float\n"
        "    default: 1\n"
    )

    with pytest.raises(ConfigDisagreesWithRegistryError, match="CapacityFactor"):
        load_config(config)


def test_a_configuration_ordering_its_indices_differently_is_accepted(
    tmp_path: Path,
) -> None:
    # otoole's published configuration does exactly this, so refusing it would
    # refuse every real model.
    from tz_ps_osemosys.config import load_config

    config = tmp_path / "config.yaml"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        "TECHNOLOGY: {dtype: str, type: set}\n"
        "TIMESLICE: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "CapacityFactor:\n"
        "    indices: [REGION, TECHNOLOGY, TIMESLICE, YEAR]\n"
        "    type: param\n"
        "    dtype: float\n"
        "    default: 1\n"
    )

    assert load_config(config).parameters["CapacityFactor"].indices == (
        "REGION",
        "TECHNOLOGY",
        "TIMESLICE",
        "YEAR",
    )


def test_a_malformed_configuration_fails_as_this_modules_error(tmp_path: Path) -> None:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedConfigError

    scalar_entry = tmp_path / "scalar.yaml"
    scalar_entry.write_text("REGION: not-a-mapping\nYEAR: {dtype: int, type: set}\n")
    with pytest.raises(MalformedConfigError, match="REGION"):
        load_config(scalar_entry)

    no_indices = tmp_path / "no_indices.yaml"
    no_indices.write_text(
        "REGION: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "CapitalCost: {type: param, dtype: float, default: 0}\n"
    )
    with pytest.raises(MalformedConfigError, match="CapitalCost"):
        load_config(no_indices)


@pytest.mark.parametrize("body", ["", "- a\n- b\n"])
def test_a_configuration_that_is_not_a_mapping_is_refused(tmp_path: Path, body: str) -> None:
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedConfigError

    config = tmp_path / "config.yaml"
    config.write_text(body)
    with pytest.raises(MalformedConfigError):
        load_config(config)


def test_a_parameter_with_no_stated_default_takes_the_registrys(tmp_path: Path) -> None:
    # Otherwise an omitted default silently becomes 0, and a sparse file would be
    # filled with zeros where the parameter declares 1.
    from tz_ps_osemosys.config import load_config

    config = tmp_path / "config.yaml"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        "TECHNOLOGY: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "AvailabilityFactor:\n"
        "    indices: [REGION, TECHNOLOGY, YEAR]\n"
        "    type: param\n"
        "    dtype: float\n"
    )

    assert load_config(config).parameters["AvailabilityFactor"].default == 1.0


def test_a_parameter_with_no_default_anywhere_is_refused(tmp_path: Path) -> None:
    # The default is used as a value, filling years a sparse source leaves out.
    # Inventing 0 for a parameter that means an upper bound turns "unlimited"
    # into "never", and the solve returns a plausible wrong answer.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingDefaultError

    config = tmp_path / "config.yaml"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        "TECHNOLOGY: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "TotalAnnualMaxCapacity:\n"
        "    indices: [REGION, TECHNOLOGY, YEAR]\n"
        "    type: param\n"
        "    dtype: float\n"
    )

    with pytest.raises(MissingDefaultError, match="TotalAnnualMaxCapacity"):
        load_config(config)


@pytest.mark.parametrize("declared", ["parameter", "sets", ""])
def test_an_entry_whose_type_is_not_understood_is_refused(tmp_path: Path, declared: str) -> None:
    # A one-character typo would otherwise remove a parameter, or a whole set,
    # and the import would report success without it.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedConfigError

    config = tmp_path / "config.yaml"
    kind = f"type: {declared}" if declared else "dtype: float"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        f"CapitalCost: {{indices: [REGION], {kind}, default: 0}}\n"
    )

    with pytest.raises(MalformedConfigError, match="CapitalCost"):
        load_config(config)


def test_a_result_entry_is_ignored_deliberately(tmp_path: Path) -> None:
    # otoole configurations also declare solver outputs. They are not inputs, so
    # they are skipped - but by name, not by falling through a filter.
    from tz_ps_osemosys.config import load_config

    config = tmp_path / "config.yaml"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "TotalCapacityAnnual: {indices: [REGION], type: result, dtype: float, default: 0}\n"
    )

    assert load_config(config).parameters == {}


def test_a_configuration_naming_a_parameter_twice_is_refused(tmp_path: Path) -> None:
    # YAML keeps the last of duplicate keys, so the earlier declaration - and
    # any difference between them - disappears without a word.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MalformedConfigError

    config = tmp_path / "config.yaml"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        "TECHNOLOGY: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "CapitalCost: {indices: [REGION, TECHNOLOGY, YEAR], type: param, default: 0}\n"
        "CapitalCost: {indices: [REGION, TECHNOLOGY, YEAR], type: param, default: 999}\n"
    )

    with pytest.raises(MalformedConfigError, match="CapitalCost"):
        load_config(config)


def test_otooles_own_default_configuration_loads() -> None:
    # `otoole setup config` hands every new user this file, and it declares
    # TradeRoute with one region. A single-region model loses nothing by that,
    # so refusing it at load time refuses the common case for a fault it may not
    # have. The data decides instead - see the importer.
    import pathlib

    import otoole
    from tz_ps_osemosys.config import load_config

    packaged = pathlib.Path(otoole.__file__).parent / "preprocess" / "config.yaml"
    config = load_config(packaged)

    assert "TradeRoute" in config.parameters
    assert "TradeRoute" in config.lossy_parameters


def test_a_declaration_naming_different_sets_is_still_refused(tmp_path: Path) -> None:
    # A dropped index position is deferred to the data; naming a set the
    # parameter does not have is a contradiction whatever the data says.
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import ConfigDisagreesWithRegistryError

    config = tmp_path / "config.yaml"
    config.write_text(
        "REGION: {dtype: str, type: set}\n"
        "TECHNOLOGY: {dtype: str, type: set}\n"
        "DAYTYPE: {dtype: str, type: set}\n"
        "YEAR: {dtype: int, type: set}\n"
        "CapacityFactor:\n"
        "    indices: [REGION, TECHNOLOGY, DAYTYPE, YEAR]\n"
        "    type: param\n"
        "    default: 1\n"
    )

    with pytest.raises(ConfigDisagreesWithRegistryError, match="CapacityFactor"):
        load_config(config)


@pytest.mark.parametrize("missing", ["REGION", "YEAR"])
def test_a_configuration_missing_a_structural_set_is_refused(missing: str, tmp_path: Path) -> None:
    # Every model states its regions and its years. A configuration declaring
    # neither can read no folder and write none that reads back, so it is
    # refused once here rather than at each end.
    import yaml
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingSetError

    declared = yaml.safe_load((DATA / "config.yaml").read_text(encoding="utf-8"))
    declared.pop(missing)
    path = tmp_path / "partial.yaml"
    path.write_text(yaml.safe_dump(declared), encoding="utf-8")

    with pytest.raises(MissingSetError, match=missing):
        load_config(path)


def test_a_parameter_indexed_by_a_set_the_configuration_omits_is_refused(tmp_path: Path) -> None:
    # A name reaches a component through the set file that declares it. With no
    # such file the column is written and read with nothing behind it, so the
    # export succeeds and every row naming a member is refused on the way back.
    import yaml
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingSetError

    declared = yaml.safe_load((DATA / "config.yaml").read_text(encoding="utf-8"))
    declared.pop("TECHNOLOGY")
    path = tmp_path / "no-technology.yaml"
    path.write_text(yaml.safe_dump(declared), encoding="utf-8")

    with pytest.raises(MissingSetError, match="TECHNOLOGY"):
        load_config(path)


def test_a_set_this_package_does_not_model_is_refused(tmp_path: Path) -> None:
    # A declared set becomes a component type by lower-casing its name, so one
    # the registry never names produces a component type nothing declares.
    import yaml
    from tz_ps_osemosys.config import load_config
    from tz_ps_osemosys.errors import MissingSetError

    declared = yaml.safe_load((DATA / "config.yaml").read_text(encoding="utf-8"))
    declared["GADGET"] = {"dtype": "str", "type": "set"}
    path = tmp_path / "gadget.yaml"
    path.write_text(yaml.safe_dump(declared), encoding="utf-8")

    with pytest.raises(MissingSetError, match="GADGET"):
        load_config(path)
