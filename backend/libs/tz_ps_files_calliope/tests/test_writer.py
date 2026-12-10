from __future__ import annotations

import logging
from collections.abc import Callable
from pathlib import Path
from typing import Any

import calliope.model
import pandas as pd
import pytest
import xarray as xr
import yaml
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.conductor_attribute import CONDUCTOR_ATTRIBUTE
from tz_ps_calliope.export import SeriesKey, build_model_definition
from tz_ps_calliope.rules import CONSTRAINTS_MATH_NAME
from tz_ps_files_calliope import CalliopeNetCDF
from tz_ps_files_calliope.calliope_model import build_calliope_model
from tz_ps_files_calliope.custom_constraints import (
    build_compiled_constraints,
    build_constraint_data,
    build_constraint_math,
)
from tz_ps_files_calliope.loader import load_calliope_model
from tz_ps_models import CustomConstraint, DerivedValue, NetworkFileWarning, NetworkModel
from tz_ps_ports import UnwritableNetworkError
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"

BuildSeriesFrames = Callable[[NetworkModel], dict[SeriesKey, pd.DataFrame]]
RewriteFile = Callable[..., Path]

_CAP = CustomConstraint(
    name="ccgt cap",
    expression='sum(TechNode[techs="ccgt"].flow_cap) <= 30000',
    description="At most 30 GW of CCGT.",
)
_FLOOR = CustomConstraint(name="floor", expression="sum(TechNode.flow_cap) >= 10")


def _load_national_scale(*constraints: CustomConstraint) -> NetworkModel:
    model = CalliopeFramework().import_network(load_calliope_model(FIXTURES / "national_scale.nc"))
    model.constraints = constraints
    return model


def _build_as_a_solve_builds(
    model: NetworkModel, build_series_frames: BuildSeriesFrames
) -> xr.Dataset:
    compiled = build_compiled_constraints(model)
    exported = build_model_definition(
        model,
        build_series_frames(model),
        {CONSTRAINTS_MATH_NAME: build_constraint_math(compiled)},
        build_constraint_data(compiled),
    )
    inputs: xr.Dataset = build_calliope_model(exported).inputs
    return inputs


def _write(model: NetworkModel, path: Path) -> calliope.model.Model:
    CalliopeNetCDF().write(model, path)
    return calliope.model.read_netcdf(path)


def _import_again(path: Path) -> NetworkModel:
    return CalliopeFramework().import_network(CalliopeNetCDF().read(path))


def _build_solved(model: NetworkModel) -> NetworkModel:
    """The network as a solve leaves it: an output constant and an output series."""
    document: dict[str, Any] = model.model_dump()
    document["status"] = "succeeded"
    document["parameters"] = [
        *document["parameters"],
        {
            "component_type": "TechNode",
            "component_name": "ccgt@region1",
            "attribute": "flow_cap[carriers=power]",
            "value_kind": "constant",
            "values": [25000.0],
        },
        {
            "component_type": "TechNode",
            "component_name": "ccgt@region1",
            "attribute": "flow_out[carriers=power]",
            "value_kind": "series",
            "values": [1000.0] * len(model.timesteps),
        },
    ]
    return NetworkModel.model_validate(document)


def _build_without_series(model: NetworkModel) -> NetworkModel:
    """National scale holds no parameter but its series."""
    return NetworkModel.model_validate({**model.model_dump(), "parameters": []})


def test_calliope_opens_the_file_with_the_inputs_of_the_model_a_solve_builds(
    tmp_path: Path, build_series_frames: BuildSeriesFrames
) -> None:
    # Arrange
    model = _load_national_scale(_CAP, _FLOOR)

    # Act
    opened = _write(model, tmp_path / "national.nc")

    # Assert
    xr.testing.assert_equal(opened.inputs, _build_as_a_solve_builds(model, build_series_frames))


def test_the_file_applies_the_constraints_maths_after_the_networks_own(tmp_path: Path) -> None:
    opened = _write(_load_national_scale(_CAP), tmp_path / "national.nc")

    assert opened.config.init.extra_math[-1] == CONSTRAINTS_MATH_NAME


def test_a_solved_versions_file_holds_its_inputs_and_no_results(
    tmp_path: Path, build_series_frames: BuildSeriesFrames
) -> None:
    # Arrange
    model = _load_national_scale(_CAP)

    # Act
    opened = _write(_build_solved(model), tmp_path / "national.nc")

    # Assert
    xr.testing.assert_equal(opened.inputs, _build_as_a_solve_builds(model, build_series_frames))
    assert list(opened.results.data_vars) == []


@pytest.mark.parametrize(
    "constraints",
    [pytest.param((_CAP, _FLOOR), id="two constraints"), pytest.param((), id="no constraint")],
)
def test_a_new_import_of_the_file_gives_the_same_constraints(
    tmp_path: Path, constraints: tuple[CustomConstraint, ...]
) -> None:
    # Arrange
    path = tmp_path / "national.nc"
    CalliopeNetCDF().write(_load_national_scale(*constraints), path)

    # Act
    imported = _import_again(path)

    # Assert
    assert imported.constraints == constraints


def test_a_new_import_of_the_file_gives_the_same_description(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / "national.nc"
    model = _load_national_scale(_CAP)
    model.description = "A national grid, written to a file and read back."

    # Act
    CalliopeNetCDF().write(model, path)

    # Assert
    assert _import_again(path).description == model.description


def test_a_new_import_of_the_file_gives_the_same_derived_values(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / "national.nc"
    model = _load_national_scale(_CAP)
    model.derived_values = (
        DerivedValue(
            name="total_capacity",
            expression="sum(TechNode.flow_cap)",
            unit="kW",
            description="How much the country can run.",
        ),
    )

    # Act
    CalliopeNetCDF().write(model, path)

    # Assert
    assert _import_again(path).derived_values == model.derived_values


def test_a_network_with_no_constraint_still_gives_its_description_and_derived_values(
    tmp_path: Path,
) -> None:
    """The writer adds the constraints maths only for a network that holds a constraint, so
    the attribute of a network without one must keep everything else it carries."""
    # Arrange
    path = tmp_path / "national.nc"
    model = _load_national_scale()
    model.description = "A national grid with no custom constraint."
    model.derived_values = (
        DerivedValue(name="total_capacity", expression="sum(TechNode.flow_cap)", unit="kW"),
    )

    # Act
    CalliopeNetCDF().write(model, path)

    # Assert
    imported = _import_again(path)
    assert imported.description == model.description
    assert imported.derived_values == model.derived_values


def test_a_network_with_no_constraint_reports_no_constraint_left_out(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """Nothing is left out, so a reader that said so would make a warning of the ordinary
    case."""
    # Arrange
    path = tmp_path / "national.nc"
    model = _load_national_scale()
    model.description = "A national grid with no custom constraint."

    # Act
    CalliopeNetCDF().write(model, path)
    with caplog.at_level(logging.WARNING):
        _import_again(path)

    # Assert
    found = (NetworkFileWarning.find_in_log_record(record) for record in caplog.records)
    assert [warning for warning in found if warning is not None] == []


def test_a_new_import_of_the_file_gives_the_network_without_the_constraints_maths(
    tmp_path: Path,
) -> None:
    # Arrange
    path = tmp_path / "national.nc"
    CalliopeNetCDF().write(_load_national_scale(_CAP, _FLOOR), path)

    # Act
    imported = _import_again(path)

    # Assert
    assert imported == _load_national_scale(_CAP, _FLOOR)


def _list_warnings(caplog: pytest.LogCaptureFixture) -> list[NetworkFileWarning]:
    found = (NetworkFileWarning.find_in_log_record(record) for record in caplog.records)
    return [warning for warning in found if warning is not None]


def test_a_new_import_of_the_file_gives_no_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    path = tmp_path / "national.nc"
    CalliopeNetCDF().write(_load_national_scale(_CAP), path)

    # Act
    with caplog.at_level(logging.WARNING):
        _import_again(path)

    # Assert
    assert _list_warnings(caplog) == []


def _remove_conductor_attribute(inputs: xr.Dataset) -> xr.Dataset:
    changed = inputs.copy()
    del changed.attrs[CONDUCTOR_ATTRIBUTE]
    return changed


def test_a_file_with_the_constraints_maths_and_no_conductor_attribute_imports_with_a_warning(
    tmp_path: Path, rewrite_calliope_file: RewriteFile, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    written = tmp_path / "national.nc"
    CalliopeNetCDF().write(_load_national_scale(_CAP), written)
    path = rewrite_calliope_file(written, inputs=_remove_conductor_attribute)

    # Act
    with caplog.at_level(logging.WARNING):
        imported = _import_again(path)

    # Assert
    (warning,) = _list_warnings(caplog)
    assert (imported.constraints, warning.location) == ((), "constraints")
    assert f"`{CONSTRAINTS_MATH_NAME}`" in warning.message
    assert f"`{CONDUCTOR_ATTRIBUTE}`" in warning.message


def _without_the_constraints_maths(decoded: dict[str, Any]) -> dict[str, Any]:
    changed = dict(decoded)
    changed["init"] = {**changed.get("init", {}), "extra_math": []}
    return changed


def _drop_constraint_inputs(inputs: xr.Dataset) -> xr.Dataset:
    return inputs.drop_vars(
        [str(name) for name in inputs.data_vars if str(name).startswith("conductor_")]
    )


def _without_the_math_attribute(attributes: dict[str, Any]) -> dict[str, Any]:
    changed = dict(attributes)
    maths = yaml.safe_load(changed["math"])
    maths["init"] = {
        name: held for name, held in maths["init"].items() if name != CONSTRAINTS_MATH_NAME
    }
    changed["math"] = yaml.safe_dump(maths)
    return changed


def test_a_file_whose_constraints_maths_was_removed_imports_without_them_and_warns(
    tmp_path: Path, rewrite_calliope_file: RewriteFile, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    written = tmp_path / "national.nc"
    CalliopeNetCDF().write(_load_national_scale(_CAP), written)
    path = rewrite_calliope_file(
        written,
        inputs=_drop_constraint_inputs,
        config=_without_the_constraints_maths,
        attributes=_without_the_math_attribute,
    )

    # Act
    with caplog.at_level(logging.WARNING):
        imported = _import_again(path)

    # Assert
    (warning,) = _list_warnings(caplog)
    assert (imported.constraints, warning.location) == ((), "constraints")
    assert f"`{CONDUCTOR_ATTRIBUTE}`" in warning.message
    assert f"`{CONSTRAINTS_MATH_NAME}`" in warning.message


def _with_t_timesteps(model: NetworkModel) -> NetworkModel:
    model.timesteps = tuple(timestep.replace(" ", "T") for timestep in model.timesteps)
    return model


def test_a_new_import_of_the_file_gives_back_each_timestep_as_written(tmp_path: Path) -> None:
    # Arrange
    model = _with_t_timesteps(_load_national_scale(_CAP))
    path = tmp_path / "national.nc"
    CalliopeNetCDF().write(model, path)

    # Act
    imported = _import_again(path)

    # Assert
    assert imported.timesteps == model.timesteps


def _shift_the_dates(inputs: xr.Dataset) -> xr.Dataset:
    # The groups are read undecoded, so the coordinate carries text, as a hand edit leaves it.
    shifted = pd.date_range("2006-01-02", periods=inputs.sizes["timesteps"], freq="h")
    return inputs.assign_coords(timesteps=[date.isoformat() for date in shifted])


def test_the_files_own_dates_win_when_an_edit_left_the_kept_labels_behind(
    tmp_path: Path, rewrite_calliope_file: RewriteFile
) -> None:
    # Arrange
    written = tmp_path / "national.nc"
    CalliopeNetCDF().write(_with_t_timesteps(_load_national_scale(_CAP)), written)
    path = rewrite_calliope_file(written, inputs=_shift_the_dates)

    # Act
    imported = _import_again(path)

    # Assert
    assert imported.timesteps[0] == "2006-01-02 00:00:00"


def test_a_timestep_that_is_not_a_date_is_refused_as_invalid(tmp_path: Path) -> None:
    # Arrange
    model = _load_national_scale(_CAP)
    model.timesteps = tuple(f"h{number}" for number in range(len(model.timesteps)))
    path = tmp_path / "national.nc"

    # Act
    with pytest.raises(UnwritableNetworkError) as raised:
        CalliopeNetCDF().write(model, path)

    # Assert
    assert path.exists() is False
    assert "`h0` is not one" in str(raised.value)


def test_a_constraint_that_does_not_resolve_on_calliope_is_refused_as_invalid_naming_it(
    tmp_path: Path,
) -> None:
    # Arrange
    ghost = CustomConstraint(name="ghost", expression='sum(TechNode[techs="ghost"].flow_cap) <= 5')
    path = tmp_path / "national.nc"

    # Act
    with pytest.raises(UnwritableNetworkError) as raised:
        CalliopeNetCDF().write(_load_national_scale(_CAP, ghost), path)

    # Assert
    assert path.exists() is False
    assert [problem.name for problem in raised.value.problems] == ["ghost"]


def test_a_network_calliope_refuses_is_unwritable_with_calliopes_own_reason(
    tmp_path: Path,
) -> None:
    # Arrange
    model = _build_without_series(_load_national_scale())

    # Act
    with pytest.raises(UnwritableNetworkError) as raised:
        CalliopeNetCDF().write(model, tmp_path / "national.nc")

    # Assert
    assert raised.value.problems == ()
    assert raised.value.detail == (
        "calliope refused the model: Must define at least one timeseries data input in a "
        "Calliope model."
    )
