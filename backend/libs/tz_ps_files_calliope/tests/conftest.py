from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
import xarray as xr
import yaml
from tz_ps_calliope.export import SeriesKey
from tz_ps_models import NetworkModel, ValueKind
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"

RewriteFile = Callable[..., Path]
BuildSeriesFrames = Callable[[NetworkModel], dict[SeriesKey, pd.DataFrame]]


def _build_series_frames(model: NetworkModel) -> dict[SeriesKey, pd.DataFrame]:
    columns: dict[SeriesKey, dict[str, list[float]]] = {}
    for component in model.components:
        for parameter in component.parameters:
            if parameter.value_kind is ValueKind.SERIES:
                key = (component.component_type, parameter.attribute)
                columns.setdefault(key, {})[component.name] = [
                    float(value) for value in parameter.values
                ]
    return {key: pd.DataFrame(held, index=list(model.timesteps)) for key, held in columns.items()}


@pytest.fixture
def build_series_frames() -> BuildSeriesFrames:
    """The network's series as the solver reads them from a handover: one frame per type
    and attribute, a column per component."""
    return _build_series_frames


def _keep(value: Any) -> Any:
    return value


@pytest.fixture
def rewrite_calliope_file(tmp_path: Path) -> RewriteFile:
    """Copy a committed fixture, or a file at a path, with its inputs, its config or its raw
    attributes changed, as a hand edit of the file would. The groups are read undecoded, so
    everything else is written back exactly as Calliope wrote it."""

    def rewrite(
        fixture: str | Path,
        *,
        inputs: Callable[[xr.Dataset], xr.Dataset] = _keep,
        config: Callable[[dict[str, Any]], dict[str, Any]] = _keep,
        attributes: Callable[[dict[str, Any]], dict[str, Any]] = _keep,
        name: str = "model.nc",
    ) -> Path:
        source = fixture if isinstance(fixture, Path) else FIXTURES / fixture
        groups: dict[str, xr.Dataset] = {}
        for group in ("inputs", "results", "attrs"):
            with xr.open_dataset(source, group=group, decode_cf=False) as opened:
                groups[group] = opened.load()
        groups["inputs"] = inputs(groups["inputs"])
        attrs = groups["attrs"].attrs
        attrs["config"] = yaml.safe_dump(config(yaml.safe_load(attrs["config"])))
        groups["attrs"].attrs.update(attributes(dict(attrs)))
        target = tmp_path / name
        for position, (group, dataset) in enumerate(groups.items()):
            dataset.to_netcdf(target, group=group, mode="w" if position == 0 else "a")
        return target

    return rewrite
