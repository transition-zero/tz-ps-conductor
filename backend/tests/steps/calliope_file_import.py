from __future__ import annotations

import importlib.util
import logging
import re
import shutil
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
import xarray as xr
import yaml
from pytest_bdd import given, parsers, then, when
from tz_ps_calliope import CalliopeFramework  # noqa: F401 - importing registers Calliope
from tz_ps_models import NetworkFileWarning
from tz_ps_ports import NetworkLoadError

from tests.support.held_values import normalise_held_value
from tz_ps_conductor.network import Network

_FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "calliope"
_SEASONAL = {"parameters": {"seasonal_factor": {"default": 1, "title": "A custom factor."}}}


@dataclass
class CalliopeImportContext:
    path: Path | None = None
    network: Network | None = None
    error: BaseException | None = None
    pair: dict[str, Path] = field(default_factory=dict)
    loaded: dict[str, Network] = field(default_factory=dict)
    warnings: list[NetworkFileWarning] = field(default_factory=list)


@pytest.fixture
def calliope_import_context() -> CalliopeImportContext:
    return CalliopeImportContext()


def _imported(context: CalliopeImportContext) -> Network:
    assert context.network is not None, repr(context.error)
    return context.network


def _rewrite(
    target: Path,
    *,
    inputs: Callable[[xr.Dataset], xr.Dataset] = lambda held: held,
    attributes: Callable[[dict[str, Any]], None] = lambda held: None,
) -> Path:
    """A copy of national_scale.nc with its inputs or attributes changed, as a hand edit
    would. The groups are read undecoded, so the rest is written back as it was."""
    groups: dict[str, xr.Dataset] = {}
    for group in ("inputs", "results", "attrs"):
        with xr.open_dataset(_FIXTURES / "national_scale.nc", group=group, decode_cf=False) as held:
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


_CHANGES: dict[str, Callable[[Path], Path]] = {
    "config.init.time_cluster is set": lambda target: _rewrite(
        target, attributes=_edit_config(lambda init: init.update(time_cluster="clusters.csv"))
    ),
    "config.init.resample is set": lambda target: _rewrite(
        target, attributes=_edit_config(lambda init: init.update(resample={"timesteps": "6h"}))
    ),
    'config.init.mode is "operate"': lambda target: _rewrite(
        target, attributes=_edit_config(lambda init: init.update(mode="operate"))
    ),
    'calliope_version is "0.6.10"': lambda target: _rewrite(
        target, attributes=_edit_config(lambda init: init.update(calliope_version="0.6.10"))
    ),
    "an input no maths declares is added": lambda target: _rewrite(
        target, inputs=_add_undeclared_ratio
    ),
    "an undeclared input varies over timesteps": lambda target: _rewrite(
        target, inputs=_add_undeclared_series
    ),
    "a custom-maths parameter varies over timesteps": lambda target: _rewrite(
        target, inputs=_add_seasonal_factor, attributes=_declare_seasonal_factor
    ),
    "the file is named model.json": lambda target: _rewrite(target.with_suffix(".json")),
    "a transmission link's flow_cap_max differs between its two nodes": lambda target: _rewrite(
        target, inputs=_split_link_capacity
    ),
}


@given(parsers.re(r'the committed Calliope fixture "(?P<fixture>[^"]+)"$'))
def _(calliope_import_context: CalliopeImportContext, fixture: str) -> None:
    calliope_import_context.path = _FIXTURES / fixture


@given(parsers.re(r'a copy of the Calliope fixture "national_scale\.nc" in which (?P<change>.+)$'))
def _(calliope_import_context: CalliopeImportContext, change: str, tmp_path: Path) -> None:
    calliope_import_context.path = _CHANGES[change](tmp_path / "model.nc")


@given("the Calliope file is loaded with load_network_file")
@when("the Calliope file is loaded with load_network_file")
def _(calliope_import_context: CalliopeImportContext, caplog: pytest.LogCaptureFixture) -> None:
    assert calliope_import_context.path is not None
    try:
        with caplog.at_level(logging.WARNING):
            calliope_import_context.network = Network.load_network_file(
                "calliope", calliope_import_context.path
            )
    except NetworkLoadError as error:
        calliope_import_context.error = error
    found = (NetworkFileWarning.find_in_log_record(record) for record in caplog.records)
    calliope_import_context.warnings = [warning for warning in found if warning is not None]


@then(
    parsers.re(
        r"the imported network holds 1 Global, (?P<nodes>\d+) Node, (?P<techs>\d+) Tech "
        r"\((?P<transmission>\d+) transmission\) and (?P<tech_nodes>\d+) TechNode over "
        r"(?P<timesteps>\d+) timesteps$"
    )
)
def _(
    calliope_import_context: CalliopeImportContext,
    nodes: str,
    techs: str,
    transmission: str,
    tech_nodes: str,
    timesteps: str,
) -> None:
    model = _imported(calliope_import_context).model
    counts = Counter(component.component_type for component in model.components)
    assert counts == {
        "Global": 1,
        "Node": int(nodes),
        "Tech": int(techs),
        "TechNode": int(tech_nodes),
    }
    linking = [
        component
        for component in model.components
        if component.component_type == "Tech" and component.metadata["base_tech"] == "transmission"
    ]
    assert len(linking) == int(transmission)
    assert len(model.timesteps) == int(timesteps)


@then("no imported TechNode names a transmission tech")
def _(calliope_import_context: CalliopeImportContext) -> None:
    model = _imported(calliope_import_context).model
    linking = {
        component.name
        for component in model.components
        if component.component_type == "Tech" and component.metadata["base_tech"] == "transmission"
    }
    named = {c.metadata["tech"] for c in model.components if c.component_type == "TechNode"}
    assert linking and named.isdisjoint(linking)


@then("the imported network validates with no problem")
def _(calliope_import_context: CalliopeImportContext) -> None:
    _imported(calliope_import_context).validate()


@then(parsers.re(r'the imported Global\'s math holds one entry, "(?P<entry>[^"]+)", with content$'))
def _(calliope_import_context: CalliopeImportContext, entry: str) -> None:
    model = _imported(calliope_import_context).model
    (held,) = [component for component in model.components if component.component_type == "Global"]
    math = yaml.safe_load(str(held.metadata["math"]))
    assert list(math) == [entry]
    assert isinstance(math[entry], dict) and math[entry]


@then("heat_to_power_ratio is unmapped on each component the file indexes it at, and on no other")
def _(calliope_import_context: CalliopeImportContext) -> None:
    assert calliope_import_context.path is not None
    with xr.open_dataset(calliope_import_context.path, group="inputs") as inputs:
        held = inputs["heat_to_power_ratio"].to_series().dropna()
    assert held.index.names == ["techs"], "the scenario reads a value indexed by techs alone"
    expected = {("Tech", str(tech)): float(value) for tech, value in held.items()}
    model = _imported(calliope_import_context).model
    found = {
        (component.component_type, component.name): component.unmapped["heat_to_power_ratio"]
        for component in model.components
        if "heat_to_power_ratio" in component.unmapped
    }
    assert found == expected


@then(
    parsers.re(r'"(?P<attribute>\w+)" is unmapped on Tech "(?P<tech>[^"]+)" as (?P<value>[\d.]+)$')
)
def _(
    calliope_import_context: CalliopeImportContext, attribute: str, tech: str, value: str
) -> None:
    held = _imported(calliope_import_context).get_component_handle("Tech", tech)
    assert held.component.unmapped[attribute] == float(value)


@then(parsers.re(r'no component holds "(?P<attribute>\w+)"$'))
def _(calliope_import_context: CalliopeImportContext, attribute: str) -> None:
    model = _imported(calliope_import_context).model
    assert not [c for c in model.components if attribute in c.unmapped or attribute in c.metadata]


@then(parsers.re(r"the import warns at (?P<location>\S+) naming (?P<named>.+)$"))
def _(calliope_import_context: CalliopeImportContext, location: str, named: str) -> None:
    here = [w for w in calliope_import_context.warnings if w.location == location]
    assert here, (location, [w.location for w in calliope_import_context.warnings])
    for fragment in re.findall(r'"([^"]+)"', named):
        assert any(fragment in w.message or fragment == w.attribute for w in here), fragment


@then(parsers.re(r"NetworkLoadError is raised naming (?P<named>.+)$"))
def _(calliope_import_context: CalliopeImportContext, named: str) -> None:
    error = calliope_import_context.error
    assert isinstance(error, NetworkLoadError), repr(error)
    for fragment in re.findall(r'"([^"]+)"', named):
        assert fragment in (error.detail or ""), (fragment, error.detail)


@then("no imported network is created")
def _(calliope_import_context: CalliopeImportContext) -> None:
    assert calliope_import_context.network is None


@when(
    parsers.re(
        r'a pandas Series over pd\.date_range\("(?P<start>[^"]+)", periods=(?P<periods>\d+), '
        r'freq="h"\) is set on TechNode "(?P<name>[^"]+)"\'s (?P<attribute>\w+)$'
    )
)
def _(
    calliope_import_context: CalliopeImportContext,
    start: str,
    periods: str,
    name: str,
    attribute: str,
) -> None:
    index = pd.date_range(start, periods=int(periods), freq="h")
    series = pd.Series([1.0] * int(periods), index=index)
    try:
        _imported(calliope_import_context).get_component_handle("TechNode", name).set(
            **{attribute: series}
        )
    except Exception as error:  # noqa: BLE001 - the refusal is what the scenario asserts
        calliope_import_context.error = error


@then("the Series write succeeds")
def _(calliope_import_context: CalliopeImportContext) -> None:
    assert calliope_import_context.error is None, repr(calliope_import_context.error)
    network = _imported(calliope_import_context)
    handle = network.get_component_handle("TechNode", "csp@region1_1")
    assert normalise_held_value(handle.find_value("source_use_max")) == (1.0,) * 120


def _find_shipped_example(name: str) -> Path:
    """The example's model.yaml inside the installed Calliope, found without importing
    calliope, whose import installs rich.pretty for the whole process."""
    spec = importlib.util.find_spec("calliope")
    assert spec is not None and spec.submodule_search_locations, "Calliope is not installed"
    package = Path(next(iter(spec.submodule_search_locations)))
    return package / "example_models" / name / "model.yaml"


@given(
    "Calliope's national_scale model.yaml with the committed series, and the committed "
    "national_scale.nc"
)
def _(calliope_import_context: CalliopeImportContext, tmp_path: Path) -> None:
    """The committed NetCDF holds series of our own in place of the example's, so the
    example is copied and its series table swapped for the same series."""
    example = tmp_path / "national_scale"
    shutil.copytree(_find_shipped_example("national_scale").parent, example)
    shutil.copyfile(
        _FIXTURES / "national_scale_time_varying_params.csv",
        example / "data_tables" / "time_varying_params.csv",
    )
    calliope_import_context.pair = {
        "model.yaml": example / "model.yaml",
        "national_scale.nc": _FIXTURES / "national_scale.nc",
    }


@when('each is loaded with load_network_file("calliope", path)')
def _(calliope_import_context: CalliopeImportContext) -> None:
    calliope_import_context.loaded = {
        label: Network.load_network_file("calliope", path)
        for label, path in calliope_import_context.pair.items()
    }


def _to_12_figures(value: Any) -> Any:
    """The committed NetCDF was built when pandas read a CSV float to within one ulp, so a
    value from the shipped CSVs can differ from it in the last bit."""
    if isinstance(value, float):
        return float(f"{value:.12g}")
    if isinstance(value, list):
        return [_to_12_figures(item) for item in value]
    if isinstance(value, dict):
        return {key: _to_12_figures(item) for key, item in value.items()}
    return value


@then("both networks hold the same components and attribute values")
def _(calliope_import_context: CalliopeImportContext) -> None:
    from_yaml, from_netcdf = (
        calliope_import_context.loaded[label] for label in ("model.yaml", "national_scale.nc")
    )
    held = {
        label: {
            (component.component_type, component.name): _to_12_figures(
                component.model_dump(mode="json")
            )
            for component in network.model.components
        }
        for label, network in (("yaml", from_yaml), ("netcdf", from_netcdf))
    }
    assert held["netcdf"], "the NetCDF file imported no component"
    assert held["yaml"].keys() == held["netcdf"].keys()
    differing = [key for key in held["yaml"] if held["yaml"][key] != held["netcdf"][key]]
    assert differing == []
    assert _to_12_figures(from_yaml.model.model_dump(mode="json")) == _to_12_figures(
        from_netcdf.model.model_dump(mode="json")
    )
