"""The OSeMOSYS framework is reached the way PyPSA's is: by registration."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

_BACKEND = Path(__file__).resolve().parents[3]


def test_the_framework_name_is_declared() -> None:
    from tz_ps_osemosys import FRAMEWORK_NAME

    assert FRAMEWORK_NAME == "OSeMOSYS"


def test_no_module_outside_the_package_names_it() -> None:
    # The composer resolves a framework by name at runtime, so nothing above the
    # framework layer should mention this package in source. import-linter bans
    # the import; this catches a plain string reference too.
    found = subprocess.run(
        ["git", "grep", "-l", "tz_ps_osemosys", "--", "src", "libs"],
        cwd=_BACKEND,
        capture_output=True,
        text=True,
    ).stdout.split()
    outside = [path for path in found if not path.startswith("libs/tz_ps_osemosys/")]
    assert outside == [], f"named outside its own package by: {outside}"


def test_the_package_imports_without_pulling_in_a_sibling_framework() -> None:
    # A framework package may depend on tz_ps_models and nothing else in the
    # workspace; importing it must not drag PyPSA (or pandas behind it) in.
    code = "import tz_ps_osemosys, sys; print('tz_ps_pypsa' in sys.modules)"
    result = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, cwd=_BACKEND
    )
    assert result.stdout.strip() == "False", result.stderr


def test_the_framework_declares_its_capability_through_the_model() -> None:
    from tz_ps_models import ComponentModel, Framework
    from tz_ps_models.framework import resolve_series_fields
    from tz_ps_osemosys import FRAMEWORK_NAME
    from tz_ps_osemosys.framework import OsemosysFramework

    Framework.register(OsemosysFramework())
    technology = ComponentModel(name="PWR_GAS", component_type="technology")

    capable = resolve_series_fields(technology, FRAMEWORK_NAME)
    assert "CapitalCost" in capable
    assert "OperationalLife" not in capable


def test_a_series_on_a_declared_attribute_is_accepted_with_the_check_on() -> None:
    from tz_ps_models import ComponentModel, Framework
    from tz_ps_models.framework import resolve_series_fields
    from tz_ps_models.parameter import Parameter, normalise_coordinates
    from tz_ps_osemosys import FRAMEWORK_NAME
    from tz_ps_osemosys.framework import OsemosysFramework

    Framework.register(OsemosysFramework())
    technology = ComponentModel(name="PWR_GAS", component_type="technology")
    capable = resolve_series_fields(technology, FRAMEWORK_NAME)

    # A component cannot reach its framework, so the caller resolves capability
    # once and hands it in - the check is on, not switched off.
    technology.set_parameter(
        Parameter(
            attribute="CapitalCost",
            coordinates=normalise_coordinates({"region": "R1"}),
            values=(1000.0, 900.0),
        ),
        capable=capable,
    )
    assert len(technology.parameters_for("CapitalCost")) == 1


def test_a_series_on_an_attribute_that_does_not_vary_is_refused() -> None:
    from tz_ps_models import ComponentModel, Framework
    from tz_ps_models.framework import resolve_series_fields
    from tz_ps_models.parameter import Parameter
    from tz_ps_osemosys import FRAMEWORK_NAME
    from tz_ps_osemosys.framework import OsemosysFramework

    Framework.register(OsemosysFramework())
    technology = ComponentModel(name="PWR_GAS", component_type="technology")
    capable = resolve_series_fields(technology, FRAMEWORK_NAME)

    with pytest.raises(ValueError, match="OperationalLife"):
        technology.set_parameter(
            Parameter(attribute="OperationalLife", values=(30.0, 30.0)), capable=capable
        )


def test_component_types_have_readable_plural_names() -> None:
    # list_name groups components for a reader; deriving it by adding "s" gives
    # "technologys" and "commoditys".
    from tz_ps_osemosys.framework import OsemosysFramework

    names = {
        component_type.name: component_type.list_name
        for component_type in OsemosysFramework().component_types
    }
    assert names["technology"] == "technologies"
    assert names["commodity"] == "commodities"
    assert names["storage"] == "storage"


def test_the_package_advertises_itself_for_discovery() -> None:
    # Nothing above the framework layer may import this package, so it cannot
    # register itself into a process that never names it. It advertises an entry
    # point instead, and the composition root loads it.
    import importlib.metadata

    advertised = {
        entry.value for entry in importlib.metadata.entry_points(group="tz_ps_composer.frameworks")
    }
    assert "tz_ps_osemosys.framework:OsemosysFramework" in advertised
