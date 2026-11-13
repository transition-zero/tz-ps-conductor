"""load_calliope_model - a Calliope file becomes a ReadModel, or a typed refusal."""

from __future__ import annotations

import importlib
import logging
import sys
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import xarray as xr
from tz_ps_calliope import CalliopeFramework
from tz_ps_models import NetworkFileWarning
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_reader_calliope.loader import load_calliope_model
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"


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


def _split_link_capacity(inputs: xr.Dataset) -> xr.Dataset:
    capacity = inputs["flow_cap_max"].copy()
    capacity.loc[{"nodes": "region1", "techs": "region1_to_region2"}] = 10000.0
    capacity.loc[{"nodes": "region2", "techs": "region1_to_region2"}] = 20000.0
    return inputs.assign(flow_cap_max=capacity)


def _split_carrier_out(inputs: xr.Dataset) -> xr.Dataset:
    carrier_out = inputs["carrier_out"].copy()
    carrier_out.loc[{"nodes": "region2", "techs": "region1_to_region2", "carriers": "power"}] = 0
    return inputs.assign(carrier_out=carrier_out)


@pytest.mark.parametrize(
    ("change", "named"),
    [
        (_split_link_capacity, ["'flow_cap_max'", "'region1_to_region2'"]),
        (_split_carrier_out, ["'carrier_out[carriers=power]'", "'region1_to_region2'"]),
    ],
    ids=["transmission", "tech-only"],
)
def test_a_tech_level_value_that_differs_between_nodes_is_refused_by_the_reader(
    change: Callable[[xr.Dataset], xr.Dataset], named: list[str], rewrite_calliope_file: Any
) -> None:
    path = rewrite_calliope_file("national_scale.nc", inputs=change)

    with pytest.raises(NetworkLoadError) as refused:
        load_calliope_model(path)

    assert refused.value.reason is LoadFailureReason.UNREADABLE_CONTENT
    assert refused.value.detail is not None
    for name in named:
        assert name in refused.value.detail


def test_a_netcdf_that_applies_operate_stores_it_as_the_pinned_file(
    rewrite_calliope_file: Any,
) -> None:
    # Calliope expands operate.yaml's dotted keys (`flow_cap.active: false`) before it
    # writes the file, so the stored content differs in form from the pinned file only.
    def apply_operate(config: dict[str, Any]) -> dict[str, Any]:
        config["init"]["extra_math"] = ["operate"]
        return config

    path = rewrite_calliope_file("national_scale.nc", config=apply_operate)

    assert load_calliope_model(path).math == {"operate": None}


def _make_init_a_string(config: dict[str, Any]) -> dict[str, Any]:
    config["init"] = "not-a-mapping"
    return config


def _make_build_a_list(config: dict[str, Any]) -> dict[str, Any]:
    config["build"] = ["not", "a", "mapping"]
    return config


@pytest.mark.parametrize(
    ("change", "named"),
    [(_make_init_a_string, "config.init"), (_make_build_a_list, "config.build")],
    ids=["init", "build"],
)
def test_a_config_section_that_is_not_a_mapping_is_refused_naming_it(
    change: Callable[[dict[str, Any]], dict[str, Any]], named: str, rewrite_calliope_file: Any
) -> None:
    path = rewrite_calliope_file("national_scale.nc", config=change)

    with pytest.raises(NetworkLoadError) as refused:
        load_calliope_model(path)

    assert refused.value.reason is LoadFailureReason.UNREADABLE_CONTENT
    assert f"{named} is not a mapping" in (refused.value.detail or "")


def _name_a_missing_attribute(attributes: dict[str, Any]) -> dict[str, Any]:
    attributes["serialised_dicts"] = [*attributes["serialised_dicts"], "ghost"]
    return attributes


def _break_the_config_yaml(attributes: dict[str, Any]) -> dict[str, Any]:
    attributes["config"] = "init: [unclosed"
    return attributes


@pytest.mark.parametrize(
    ("change", "named"),
    [(_name_a_missing_attribute, '"ghost"'), (_break_the_config_yaml, '"config"')],
    ids=["missing-attribute", "unparseable-yaml"],
)
def test_attributes_that_cannot_be_decoded_are_refused_naming_the_attribute(
    change: Callable[[dict[str, Any]], dict[str, Any]], named: str, rewrite_calliope_file: Any
) -> None:
    path = rewrite_calliope_file("national_scale.nc", attributes=change)

    with pytest.raises(NetworkLoadError) as refused:
        load_calliope_model(path)

    assert refused.value.reason is LoadFailureReason.UNREADABLE_CONTENT
    assert named in (refused.value.detail or "")


def _rename_labels(inputs: xr.Dataset) -> xr.Dataset:
    return inputs.assign_coords(
        techs=[{"ccgt": "a@b", "battery": "a"}.get(str(t), str(t)) for t in inputs["techs"].values],
        nodes=[
            {"region1": "c", "region2": "b@c"}.get(str(n), str(n)) for n in inputs["nodes"].values
        ],
    )


def test_two_tech_node_pairs_that_compose_to_one_name_are_refused_naming_both(
    rewrite_calliope_file: Any,
) -> None:
    path = rewrite_calliope_file("national_scale.nc", inputs=_rename_labels)

    with pytest.raises(NetworkLoadError) as refused:
        load_calliope_model(path)

    assert refused.value.reason is LoadFailureReason.UNREADABLE_CONTENT
    detail = refused.value.detail or ""
    assert "a@b@c" in detail
    assert "tech 'a@b' at node 'c'" in detail
    assert "tech 'a' at node 'b@c'" in detail


def _find_warnings(caplog: pytest.LogCaptureFixture) -> list[NetworkFileWarning]:
    found = (NetworkFileWarning.find_in_log_record(record) for record in caplog.records)
    return [warning for warning in found if warning is not None]


def _add_undeclared_inputs(inputs: xr.Dataset) -> xr.Dataset:
    per_tech = xr.DataArray([2.5, 3.5], dims=["techs"], coords={"techs": ["ccgt", "csp"]})
    over_time = xr.DataArray([1.0] * inputs.sizes["timesteps"], dims=["timesteps"])
    return inputs.assign(mystery_ratio=per_tech, mystery_series=over_time)


def test_an_undeclared_input_imports_with_a_warning_and_the_value_in_unmapped(
    rewrite_calliope_file: Any, caplog: pytest.LogCaptureFixture
) -> None:
    path = rewrite_calliope_file("national_scale.nc", inputs=_add_undeclared_inputs)

    with caplog.at_level(logging.WARNING):
        read = load_calliope_model(path)
    model = CalliopeFramework().import_network(read)

    held = {c.name: c.unmapped for c in model.components if c.component_type == "Tech"}
    assert held["ccgt"]["mystery_ratio"] == 2.5
    assert held["csp"]["mystery_ratio"] == 3.5
    kept = [w for w in _find_warnings(caplog) if w.attribute == "mystery_ratio"]
    assert {(w.component_type, w.name) for w in kept} == {("Tech", "ccgt"), ("Tech", "csp")}
    assert not any(w.value_left_out for w in kept)


def test_an_undeclared_input_over_timesteps_is_left_out_with_a_warning(
    rewrite_calliope_file: Any, caplog: pytest.LogCaptureFixture
) -> None:
    path = rewrite_calliope_file("national_scale.nc", inputs=_add_undeclared_inputs)

    with caplog.at_level(logging.WARNING):
        read = load_calliope_model(path)

    assert "mystery_series" not in read.inputs
    (left_out,) = [w for w in _find_warnings(caplog) if w.attribute == "mystery_series"]
    assert (left_out.component_type, left_out.name) == ("Global", "global")
    assert left_out.value_left_out


def _set_calliope_version(version: str) -> Callable[[dict[str, Any]], dict[str, Any]]:
    def change(config: dict[str, Any]) -> dict[str, Any]:
        config["init"]["calliope_version"] = version
        return config

    return change


def test_a_model_for_another_calliope_version_imports_with_a_warning_naming_both(
    rewrite_calliope_file: Any, caplog: pytest.LogCaptureFixture
) -> None:
    path = rewrite_calliope_file("national_scale.nc", config=_set_calliope_version("0.6.10"))

    with caplog.at_level(logging.WARNING):
        read = load_calliope_model(path)

    assert read.inputs
    (warning,) = [w for w in _find_warnings(caplog) if w.attribute == "calliope_version"]
    assert (warning.component_type, warning.name) == ("Global", "global")
    assert '"0.6.10"' in warning.message
    assert '"0.7.0"' in warning.message


def _alternate_timestep_weights(inputs: xr.Dataset) -> xr.Dataset:
    count = inputs.sizes["timesteps"]
    weights = [1.0 if index % 2 == 0 else 5.0 for index in range(count)]
    return inputs.assign(timestep_weights=xr.DataArray(weights, dims=["timesteps"]))


def test_timestep_weights_other_than_1_are_left_out_with_a_warning(
    rewrite_calliope_file: Any, caplog: pytest.LogCaptureFixture
) -> None:
    path = rewrite_calliope_file("national_scale.nc", inputs=_alternate_timestep_weights)

    with caplog.at_level(logging.WARNING):
        read = load_calliope_model(path)

    assert "timestep_weights" not in read.inputs
    (left_out,) = [w for w in _find_warnings(caplog) if w.attribute == "timestep_weights"]
    assert (left_out.component_type, left_out.name) == ("Global", "global")
    assert left_out.value_left_out
