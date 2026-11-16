from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import xarray as xr
import yaml
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"

RewriteFile = Callable[..., Path]


def _keep(value: Any) -> Any:
    return value


@pytest.fixture
def rewrite_calliope_file(tmp_path: Path) -> RewriteFile:
    """Copy a committed fixture with its inputs, its config or its raw attributes changed,
    as a hand edit of the file would. The groups are read undecoded, so everything else is
    written back exactly as Calliope wrote it."""

    def rewrite(
        fixture: str,
        *,
        inputs: Callable[[xr.Dataset], xr.Dataset] = _keep,
        config: Callable[[dict[str, Any]], dict[str, Any]] = _keep,
        attributes: Callable[[dict[str, Any]], dict[str, Any]] = _keep,
        name: str = "model.nc",
    ) -> Path:
        groups: dict[str, xr.Dataset] = {}
        for group in ("inputs", "results", "attrs"):
            with xr.open_dataset(FIXTURES / fixture, group=group, decode_cf=False) as opened:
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
