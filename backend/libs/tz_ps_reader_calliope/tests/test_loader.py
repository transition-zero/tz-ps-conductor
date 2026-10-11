"""load_calliope_model - a Calliope file becomes a ReadModel, or a typed refusal."""

from __future__ import annotations

import importlib
import sys
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import xarray as xr
from tz_ps_calliope import CalliopeFramework
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_reader_calliope.loader import load_calliope_model

FIXTURES = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "calliope"


def _count(
    path: Path, load: Callable[[Path], Any] = load_calliope_model
) -> tuple[Counter[str], int]:
    model = CalliopeFramework().import_network(load(path))
    return Counter(component.component_type for component in model.components), len(model.timesteps)


def test_netcdf_import_needs_no_calliope(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange: the reader is imported afresh, so an import of calliope anywhere in it
    # fails here.
    monkeypatch.setitem(sys.modules, "calliope", None)
    for name in [name for name in sys.modules if name.startswith("tz_ps_reader_calliope")]:
        monkeypatch.delitem(sys.modules, name)
    loader = importlib.import_module("tz_ps_reader_calliope.loader")

    # Act
    counts, timesteps = _count(FIXTURES / "national_scale.nc", loader.load_calliope_model)

    # Assert
    assert counts == {"Global": 1, "Node": 5, "Tech": 8, "TechNode": 7}
    assert timesteps == 120


def _split_power(inputs: xr.Dataset) -> xr.Dataset:
    power = inputs.sel(carriers=["power"])
    return xr.concat(
        [power.assign_coords(carriers=["Power"]), power],
        dim="carriers",
        data_vars="minimal",
        coords="minimal",
        compat="override",
    )


@pytest.mark.parametrize(
    ("fixture", "named"),
    [("bad_label", ['"power,hv"']), ("power_and_Power", ['"Power"', '"power"'])],
    ids=["comma", "case-only"],
)
def test_a_label_composer_cannot_name_is_refused(
    fixture: str, named: list[str], rewrite_calliope_file: Any
) -> None:
    path = (
        FIXTURES / "bad_label.nc"
        if fixture == "bad_label"
        else rewrite_calliope_file("national_scale.nc", inputs=_split_power)
    )

    with pytest.raises(NetworkLoadError) as refused:
        load_calliope_model(path)

    assert refused.value.reason is LoadFailureReason.UNREADABLE_CONTENT
    assert refused.value.detail is not None
    for label in named:
        assert label in refused.value.detail


def test_a_file_that_is_not_netcdf_is_refused_naming_its_suffix(tmp_path: Path) -> None:
    path = tmp_path / "model.json"
    path.write_text("{}", encoding="utf-8")

    with pytest.raises(NetworkLoadError) as refused:
        load_calliope_model(path)

    assert refused.value.reason is LoadFailureReason.UNREADABLE_CONTENT
    assert "'.json'" in (refused.value.detail or "")


def test_a_netcdf_file_calliope_did_not_write_is_unreadable(tmp_path: Path) -> None:
    path = tmp_path / "other.nc"
    xr.Dataset({"x": ("t", [1.0])}).to_netcdf(path)

    with pytest.raises(NetworkLoadError) as refused:
        load_calliope_model(path)

    assert refused.value.reason is LoadFailureReason.UNREADABLE_CONTENT


@pytest.mark.parametrize("suffix", [".yaml", ".yml"])
def test_a_model_yaml_without_the_extra_names_it(
    suffix: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange: the model.yaml module is imported afresh, so its import of calliope fails.
    monkeypatch.setitem(sys.modules, "calliope", None)
    monkeypatch.delitem(sys.modules, "tz_ps_reader_calliope._model_yaml", raising=False)
    path = tmp_path / f"model{suffix}"
    path.write_text("config: {init: {name: refused}}\n", encoding="utf-8")

    # Act
    with pytest.raises(NetworkLoadError) as refused:
        load_calliope_model(path)

    # Assert
    assert refused.value.reason is LoadFailureReason.LOAD_FAILED
    assert "tz-ps-reader-calliope[yaml]" in (refused.value.detail or "")


@pytest.mark.parametrize(
    ("path", "reason"),
    [
        ("https://example.com/model.yaml", LoadFailureReason.NOT_A_FILE),
        ("absent/model.yaml", LoadFailureReason.FILE_NOT_FOUND),
    ],
    ids=["remote", "absent"],
)
def test_a_model_yaml_that_cannot_be_opened_names_why(
    path: str, reason: LoadFailureReason, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)

    with pytest.raises(NetworkLoadError) as refused:
        load_calliope_model(path)

    assert refused.value.reason is reason


def test_a_model_yaml_calliope_refuses_is_unreadable_naming_calliope(tmp_path: Path) -> None:
    path = tmp_path / "model.yaml"
    path.write_text("config: {init: {name: nothing}}\n", encoding="utf-8")

    with pytest.raises(NetworkLoadError) as refused:
        load_calliope_model(path)

    assert refused.value.reason is LoadFailureReason.UNREADABLE_CONTENT
    assert "Calliope could not read the model" in (refused.value.detail or "")
