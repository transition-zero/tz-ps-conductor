from __future__ import annotations

import tempfile
from collections.abc import Callable
from pathlib import Path

import pandas as pd
import pypsa
import xarray as xr
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures"
GENERATED_FILE = "big.nc"
GARBAGE_FILE = "garbage.nc"
UNNAMED_ROW_FILE = "unnamed-row.nc"
LIMIT_IN_REFUSALS = 200_000


def read_upload(file_name: str) -> bytes:
    """The bytes of a file the scenarios and tests name. Each is generated, except one
    under `tests/fixtures`."""
    if file_name == GENERATED_FILE:
        return b"\0" * (LIMIT_IN_REFUSALS + 1)
    if file_name.lower().endswith((".yaml", ".yml")):
        return b"config:\n  init:\n    name: uploaded\n"
    if file_name == GARBAGE_FILE:
        return b"this is not a network file\n" * 64
    if file_name == UNNAMED_ROW_FILE:
        return _write_unnamed_row_file()
    if file_name in _GENERATED_FILES:
        return _write_netcdf(_GENERATED_FILES[file_name]())
    if file_name in _RAW_META_BY_FILE:
        return _write_netcdf_with_raw_meta(_RAW_META_BY_FILE[file_name])
    return (FIXTURES / file_name).read_bytes()


def _write_unnamed_row_file() -> bytes:
    network = pypsa.Network(name="unnamed-row")
    network.add("Bus", "b0")
    network.add("Carrier", "coal")
    carriers = network.components["carriers"].static
    carriers.loc[""] = carriers.loc["coal"]
    carriers.loc["", "co2_emissions"] = 0.9
    return _write_netcdf(network)


def _write_netcdf(network: pypsa.Network) -> bytes:
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "network.nc"
        network.export_to_netcdf(str(path))
        return path.read_bytes()


# PyPSA always writes `meta` as JSON of a dict, so these are written over its attribute.
_RAW_META_BY_FILE = {"meta-not-json.nc": "{not json", "meta-not-an-object.nc": "[1, 2]"}


def _write_netcdf_with_raw_meta(raw: str) -> bytes:
    with tempfile.TemporaryDirectory() as directory:
        exported = Path(directory) / "exported.nc"
        _build_two_generators().export_to_netcdf(str(exported))
        with xr.open_dataset(exported) as dataset:
            loaded = dataset.load()
        loaded.attrs["meta"] = raw
        rewritten = Path(directory) / "network.nc"
        loaded.to_netcdf(rewritten)
        return rewritten.read_bytes()


def _build_network_named(name: str) -> pypsa.Network:
    network = pypsa.Network(name=name)
    network.add("Bus", ["b0", "b1"])
    network.add("Generator", "g0", bus="b0")
    return network


def _build_two_generators() -> pypsa.Network:
    network = pypsa.Network(name="two-generators")
    network.set_snapshots(pd.date_range("2030-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
    network.add("Bus", "b0")
    network.add("Generator", "g0", bus="b0", p_nom=100.0, marginal_cost=7.0)
    network.add("Generator", "g1", bus="b0", p_nom=50.0)
    return network


def _build_text_in_a_number() -> pypsa.Network:
    network = _build_two_generators()
    generators = network.components["generators"].static
    # NetCDF refuses a column mixing text and numbers, so g1's number goes in as text.
    generators["p_nom"] = ["lots", "50"]
    return network


def _build_negative_capacity() -> pypsa.Network:
    network = _build_two_generators()
    network.components["generators"].static.loc["g0", "p_nom"] = -900.0
    return network


def _build_text_in_a_series() -> pypsa.Network:
    network = _build_two_generators()
    network.components["generators"].dynamic["p_max_pu"] = pd.DataFrame(
        {"g0": ["a", "0.5", "1"], "g1": ["1", "0.5", "0.25"]}, index=network.snapshots
    )
    return network


def _build_whitespace_in_a_name() -> pypsa.Network:
    network = pypsa.Network(name="whitespace-in-a-name")
    network.set_snapshots(pd.date_range("2030-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
    network.add("Bus", "b0")
    network.add("Generator", "g\xa0", bus="b0", p_nom=100.0)
    network.components["generators"].dynamic["p_max_pu"] = pd.DataFrame(
        {"g\xa0": [1.0, 0.5, 0.25]}, index=network.snapshots
    )
    return network


def _build_names_the_same_once_stripped() -> pypsa.Network:
    network = _build_two_generators()
    network.add("Generator", "g0\xa0", bus="b0", p_nom=10.0)
    return network


def _build_multi_period() -> pypsa.Network:
    network = pypsa.Network(name="multi-period")
    network.add("Bus", "b0")
    times = pd.date_range("2030-01-01", periods=2, freq="h")
    # pypsa types `snapshots` as a plain Sequence; a MultiIndex is what a multi-period
    # model carries.
    network.snapshots = pd.MultiIndex.from_product(  # type: ignore[assignment]
        [[2030, 2040], times], names=["period", "timestep"]
    )
    return network


def _build_empty() -> pypsa.Network:
    return pypsa.Network(name="skeleton")


def _build_dated() -> pypsa.Network:
    network = pypsa.Network(name="dated")
    network.set_snapshots(list(pd.date_range("2013-01-01", periods=2, freq="h")))
    network.add("Bus", "b0")
    return network


def _build_labelled() -> pypsa.Network:
    network = pypsa.Network(name="labelled")
    network.set_snapshots(["2013-01-01T00:00", "2013-01-01T01:00"])
    network.add("Bus", "b0")
    return network


def _build_undeclared_column() -> pypsa.Network:
    # Written onto the static table directly, which is how a fork's own column reaches a
    # file: PyPSA's own `add` would refuse a keyword it does not declare.
    network = pypsa.Network(name="forked")
    network.add("Bus", "b0")
    network.components["buses"].static["country"] = "DE"
    return network


_CAP = {
    "name": "cap",
    "expression": "sum(Generator.p_nom) <= 200",
    "description": "Fleet capacity",
}
_SHARE = {"name": "share", "expression": "sum(Generator.p_nom) >= 0.5 * sum(Generator.p_nom)"}
_BROKEN = {"name": "broken", "expression": "sum(Foo.p_nom) <= 5"}


def _build_with_constraints(constraints: object) -> pypsa.Network:
    network = _build_two_generators()
    network.meta["composer"] = {"constraints": constraints}
    return network


def _build_with_both_meta_keys() -> pypsa.Network:
    network = _build_two_generators()
    network.meta["conductor"] = {"constraints": [_CAP]}
    network.meta["composer"] = {"constraints": [_SHARE]}
    return network


def _build_with_composer_list() -> pypsa.Network:
    network = _build_two_generators()
    network.meta["composer"] = [_CAP]
    return network


_GENERATED_FILES: dict[str, Callable[[], pypsa.Network]] = {
    "unnamed-network.nc": lambda: _build_network_named(""),
    "named-network.nc": lambda: _build_network_named("elsewhere"),
    "small-net.nc": lambda: _build_network_named("small-net"),
    "empty.nc": _build_empty,
    "dated.nc": _build_dated,
    "labelled.nc": _build_labelled,
    "undeclared-column.nc": _build_undeclared_column,
    "constraints-in-meta.nc": lambda: _build_with_constraints([_CAP, _SHARE]),
    "constraints-under-both-keys.nc": _build_with_both_meta_keys,
    "null-constraints.nc": lambda: _build_with_constraints(None),
    "composer-not-an-object.nc": _build_with_composer_list,
    "constraints-repeated-in-case.nc": lambda: _build_with_constraints(
        [_CAP, {**_SHARE, "name": "CAP"}]
    ),
    "one-bad-constraint.nc": lambda: _build_with_constraints([_CAP, _BROKEN]),
    "malformed-constraints.nc": lambda: _build_with_constraints("sum(Generator.p_nom) <= 5"),
    "valid-values.nc": _build_two_generators,
    "text-in-a-number.nc": _build_text_in_a_number,
    "text-in-a-series.nc": _build_text_in_a_series,
    "negative-capacity.nc": _build_negative_capacity,
    "multi-period.nc": _build_multi_period,
    "whitespace-in-a-name.nc": _build_whitespace_in_a_name,
    "names-the-same-once-stripped.nc": _build_names_the_same_once_stripped,
}
