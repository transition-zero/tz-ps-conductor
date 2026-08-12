"""Acceptance evidence: the model holds the OSeMOSYS Atlantis dataset.

Atlantis is read by ``tz_ps_osemosys`` and each behaviour the dataset needs is
asserted against what that produces.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_models.component import ComponentKey, ComponentModel
from tz_ps_models.errors import ValueCountError
from tz_ps_models.framework import resolve_series_fields
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import Parameter, ValueKind
from tz_ps_osemosys.importer import ImportResult
from tz_ps_osemosys.io import import_datafile

DATA_FILE = Path(__file__).parent / "data" / "osemosys" / "Atlantis_BAU.txt"
CONFIG = (
    Path(__file__).parents[1] / "libs" / "tz_ps_osemosys" / "tests" / "data" / "osemosys-full.yaml"
)
FRAMEWORK = "OSeMOSYS"
YEARS = 27


@pytest.fixture(scope="module")
def atlantis() -> ImportResult:
    return import_datafile(DATA_FILE, CONFIG, name="atlantis")


@pytest.fixture
def registered_osemosys(monkeypatch: pytest.MonkeyPatch) -> None:
    """The OSeMOSYS framework, registered for one test.

    Framework.register writes to a process-global registry, so it is restored
    afterwards: leaving it registered changes what every later test sees.
    """
    from tz_ps_models.framework import Framework, _frameworks
    from tz_ps_osemosys.framework import OsemosysFramework

    monkeypatch.setattr("tz_ps_models.framework._frameworks", dict(_frameworks))
    Framework.register(OsemosysFramework())


def _technology(result: ImportResult, name: str) -> ComponentModel:
    held = result.network.get(ComponentKey(name=name, component_type="technology"))
    assert held is not None, f"no technology named {name}"
    return held


# --------------------------------------------------------------------------- #
# Each test below is one thing this dataset could not be held without, asserted
# against what the importer actually produces.
# --------------------------------------------------------------------------- #


def test_atlantis_loads_without_loss(atlantis: ImportResult) -> None:
    """Every value the source states is held.

    The count is checked against the source itself in the importer's own suite;
    here it is pinned so a regression shows up as a number rather than a shrug.
    """
    assert atlantis.report.parameter_count == 305
    # Counted from what the network holds, not from what the importer offered:
    # a parameter that overwrote another in the same slot would still be counted.
    held = sum(len(component.parameters) for component in atlantis.network.components)
    assert held == 305
    atlantis.network.validate_values()


def test_multidimensional_parameters_are_all_held(atlantis: ImportResult) -> None:
    """A component holds one slot per attribute *and coordinates*, not per attribute.

    CSP has six CapacityFactor series in the source, one per time slice.
    """
    held = _technology(atlantis, "CSP").parameters_for("CapacityFactor")
    assert len(held) == 6
    assert {dict(p.coordinates)["timeslice"] for p in held} == {"ID", "IN", "SD", "SN", "WD", "WN"}


def test_year_and_timeslice_can_both_vary(atlantis: ImportResult) -> None:
    """A value may vary over the year and also be pinned by a time slice.

    Each of CSP's six series still spans all 27 years, so neither axis was
    collapsed into the other.
    """
    held = _technology(atlantis, "CSP").parameters_for("CapacityFactor")
    assert all(len(p.values) == YEARS for p in held)
    assert all(p.value_kind is ValueKind.SERIES for p in held)


def test_data_belonging_to_no_component_has_a_home(atlantis: ImportResult) -> None:
    """Data naming no entity lands somewhere rather than being dropped.

    YearSplit, the Conversion tables and ReserveMargin name no technology, fuel,
    emission or storage. They belong to the time definition and the model, which
    the registry says because tz-osemosys declares them there.
    """
    network = atlantis.network
    time_definition = network.get(
        ComponentKey(name="TIME_DEFINITION", component_type="time_definition")
    )
    model = network.get(ComponentKey(name="MODEL", component_type="model"))
    assert time_definition is not None and model is not None

    assert time_definition.parameters_for("YearSplit")
    for conversion in ("Conversionld", "Conversionlh", "Conversionls"):
        assert time_definition.parameters_for(conversion), conversion
    assert model.parameters_for("ReserveMargin")

    # Exactly one of each, however many parameters land on them.
    for component_type in ("model", "time_definition"):
        assert sum(1 for c in network.components if c.component_type == component_type) == 1


def test_series_length_is_validated_against_timesteps(atlantis: ImportResult) -> None:
    """A series must hold one value per timestep."""
    atlantis.network.validate_values()

    network = NetworkModel(name="throwaway", framework_name=FRAMEWORK, timesteps=("a", "b", "c"))
    component = ComponentModel(name="CSP", component_type="technology")
    component.set_parameter(
        Parameter(attribute="CapacityFactor", values=tuple(0.0 for _ in range(162))),
        check_capability=False,
    )
    network.add_or_replace(component)

    with pytest.raises(ValueCountError, match="162 values"):
        network.validate_values()


def test_constants_and_flags_are_represented_as_themselves(atlantis: ImportResult) -> None:
    """A value that does not vary is held as one value.

    OperationalLife is indexed by region and technology with no year axis, so it
    is a constant rather than the same number twenty-seven times.
    """
    held = _technology(atlantis, "CSP").parameters_for("OperationalLife")
    assert held
    assert all(p.value_kind is ValueKind.CONSTANT for p in held)
    assert all(len(p.values) == 1 for p in held)


def test_per_parameter_defaults_have_a_home(
    atlantis: ImportResult, registered_osemosys: None
) -> None:
    """An unstated value reads as its default.

    DIESEL_GEN states no CapacityFactor, so a read should give the OSeMOSYS
    default of 1 rather than nothing.
    """
    diesel = ComponentKey(name="DIESEL_GEN", component_type="technology")
    assert atlantis.network.effective_value(diesel, "CapacityFactor") == 1.0


def test_a_framework_can_declare_capability_without_a_registry(
    atlantis: ImportResult, registered_osemosys: None
) -> None:
    """A framework with no generated component classes can declare capability.

    PyPSA gets this from a generated component table. OSeMOSYS derives it from
    its own registry: a parameter varies over time exactly when it is indexed by
    year.
    """
    capable = resolve_series_fields(_technology(atlantis, "CSP"), FRAMEWORK)
    assert "CapitalCost" in capable
    assert "OperationalLife" not in capable
