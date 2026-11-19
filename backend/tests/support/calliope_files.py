from __future__ import annotations

import importlib.util
from collections.abc import Callable
from pathlib import Path
from typing import Any

import xarray as xr
import yaml
from tz_ps_testing.paths import BACKEND

CALLIOPE_FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"
NATIONAL_SCALE = "national_scale.nc"
SHIPPED_NATIONAL_SCALE = "model.yaml"
_SEASONAL = {"parameters": {"seasonal_factor": {"default": 1, "title": "A custom factor."}}}


def write_calliope_file(directory: Path, file_name: str) -> Path:
    """A committed fixture is answered where it lies, and the shipped model.yaml inside the
    installed Calliope, because it names the files beside it. Every other file is a copy
    of national_scale.nc with one change, written into ``directory``."""
    if file_name == SHIPPED_NATIONAL_SCALE:
        return find_shipped_example("national_scale")
    if (CALLIOPE_FIXTURES / file_name).is_file():
        return CALLIOPE_FIXTURES / file_name
    return _CHANGED_FILES[file_name](directory / file_name)


def find_shipped_example(name: str) -> Path:
    """Found without importing calliope, whose import installs rich.pretty for the whole
    process."""
    spec = importlib.util.find_spec("calliope")
    if spec is None or not spec.submodule_search_locations:
        raise AssertionError("expected Calliope installed, found none")
    package = Path(next(iter(spec.submodule_search_locations)))
    return package / "example_models" / name / "model.yaml"


def read_input_by_tech(path: Path, attribute: str) -> dict[str, float]:
    """Each value of ``attribute`` the file's inputs hold, by tech. Raises AssertionError
    when the file indexes it by more than techs."""
    with xr.open_dataset(path, group="inputs") as inputs:
        held = inputs[attribute].to_series().dropna()
    if held.index.names != ["techs"]:
        raise AssertionError(f"expected {attribute!r} indexed by techs, found {held.index.names}")
    return {str(tech): float(value) for tech, value in held.items()}


def _rewrite(
    target: Path,
    *,
    inputs: Callable[[xr.Dataset], xr.Dataset] = lambda held: held,
    attributes: Callable[[dict[str, Any]], None] = lambda held: None,
) -> Path:
    """The groups are read undecoded, so what the change leaves is written back as it was,
    as a hand edit would leave it."""
    groups: dict[str, xr.Dataset] = {}
    for group in ("inputs", "results", "attrs"):
        with xr.open_dataset(
            CALLIOPE_FIXTURES / NATIONAL_SCALE, group=group, decode_cf=False
        ) as held:
            groups[group] = held.load()
    groups["inputs"] = inputs(groups["inputs"])
    attributes(groups["attrs"].attrs)
    for position, (group, dataset) in enumerate(groups.items()):
        dataset.to_netcdf(target, group=group, mode="w" if position == 0 else "a")
    return target


def _edit_config(edit: Callable[[dict[str, Any]], None]) -> Callable[[dict[str, Any]], None]:
    def apply(attributes: dict[str, Any]) -> None:
        config = yaml.safe_load(attributes["config"])
        edit(config["init"])
        attributes["config"] = yaml.safe_dump(config)

    return apply


def _add_seasonal_factor(inputs: xr.Dataset) -> xr.Dataset:
    factor = xr.DataArray([1.0] * inputs.sizes["timesteps"], dims=["timesteps"])
    return inputs.assign(seasonal_factor=factor)


def _declare_seasonal_factor(attributes: dict[str, Any]) -> None:
    _edit_config(lambda init: init.update(extra_math=["seasonal"]))(attributes)
    math = yaml.safe_load(attributes["math"])
    math["init"]["seasonal"] = _SEASONAL
    attributes["math"] = yaml.safe_dump(math)


def _add_undeclared_ratio(inputs: xr.Dataset) -> xr.Dataset:
    ratio = xr.DataArray([2.5, 3.5], dims=["techs"], coords={"techs": ["ccgt", "csp"]})
    return inputs.assign(mystery_ratio=ratio)


def _add_undeclared_series(inputs: xr.Dataset) -> xr.Dataset:
    series = xr.DataArray([1.0] * inputs.sizes["timesteps"], dims=["timesteps"])
    return inputs.assign(mystery_series=series)


def _split_link_capacity(inputs: xr.Dataset) -> xr.Dataset:
    capacity = inputs["flow_cap_max"].copy()
    capacity.loc[{"nodes": "region1", "techs": "region1_to_region2"}] = 10000.0
    capacity.loc[{"nodes": "region2", "techs": "region1_to_region2"}] = 20000.0
    return inputs.assign(flow_cap_max=capacity)


_CHANGED_FILES: dict[str, Callable[[Path], Path]] = {
    "time-clustered.nc": lambda target: _rewrite(
        target, attributes=_edit_config(lambda init: init.update(time_cluster="clusters.csv"))
    ),
    "resampled.nc": lambda target: _rewrite(
        target, attributes=_edit_config(lambda init: init.update(resample={"timesteps": "6h"}))
    ),
    "operate-mode.nc": lambda target: _rewrite(
        target, attributes=_edit_config(lambda init: init.update(mode="operate"))
    ),
    "calliope-0.6.10.nc": lambda target: _rewrite(
        target, attributes=_edit_config(lambda init: init.update(calliope_version="0.6.10"))
    ),
    "undeclared-ratio.nc": lambda target: _rewrite(target, inputs=_add_undeclared_ratio),
    "undeclared-series.nc": lambda target: _rewrite(target, inputs=_add_undeclared_series),
    "seasonal-factor-series.nc": lambda target: _rewrite(
        target, inputs=_add_seasonal_factor, attributes=_declare_seasonal_factor
    ),
    "model.json": _rewrite,
    "split-link-capacity.nc": lambda target: _rewrite(target, inputs=_split_link_capacity),
}
