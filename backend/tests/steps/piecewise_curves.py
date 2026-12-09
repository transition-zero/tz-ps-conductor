from __future__ import annotations

import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pandas as pd
import pypsa
import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentModel, NetworkFileWarning, Parameter
from tz_ps_models.errors import ValueShapeError
from tz_ps_models.parameter import ValueKind
from tz_ps_models.values import is_curve_value

from tests.support.held_values import normalise_held_value
from tz_ps_conductor.errors import InvalidComponentAttributesError
from tz_ps_conductor.network import Network

# A curve's x axis is a second registry-declared attribute, not a fixed name, so it is
# looked up rather than assumed.
_X_ATTRIBUTE = {"marginal_cost": "p_pu"}


@dataclass
class CurveContext:
    network: Network | None = None
    pypsa_network: pypsa.Network | None = None
    buses: tuple[str, str] = ("", "")
    attached: ComponentModel | None = None
    refusal: Exception | None = None
    curve: tuple[tuple[float, ...], tuple[float, ...]] = ((), ())
    # Every curve written so far, so a second Given can rewrite the file with both:
    # attribute -> {component name: (x, y)}.
    curve_entries: dict[str, dict[str, tuple[tuple[float, ...], tuple[float, ...]]]] = field(
        default_factory=dict
    )
    path: Path | None = None
    log_records: list[logging.LogRecord] = field(default_factory=list)


@pytest.fixture
def curve_context() -> CurveContext:
    return CurveContext()


def _curve_payload(points: str) -> dict[str, float]:
    # The x coordinate keeps its written spelling, string not float: "0" and
    # "0.0" name the same breakpoint, and a Python float key would silently
    # collapse the two before the write ever sees them.
    pairs = (pair.strip().split(":") for pair in points.split(","))
    return {x: float(y) for x, y in pairs}


def _expected_curve(points: str) -> tuple[tuple[float, ...], tuple[float, ...]]:
    paired = sorted(
        ((float(x), y) for x, y in _curve_payload(points).items()), key=lambda pair: pair[0]
    )
    return tuple(x for x, _ in paired), tuple(y for _, y in paired)


def _attach(context: CurveContext, component_type: str, name: str, **attributes: Any) -> None:
    assert context.network is not None
    curves = {key: value for key, value in attributes.items() if is_curve_value(value)}
    scalars = {key: value for key, value in attributes.items() if key not in curves}
    try:
        context.network.add_component(component_type, name, **scalars)
        handle = context.network.get_component_handle(component_type, name)
        handle.set_curve(**curves)
        context.attached = handle.component
    except Exception as refusal:  # noqa: BLE001 - the refusal is what a scenario asserts
        context.refusal = refusal


@given(parsers.parse('a PyPSA network with buses "{first}" and "{second}"'))
def _(curve_context: CurveContext, first: str, second: str) -> None:
    network = Network(name="curves", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Bus", first)
    network.add_component("Bus", second)
    curve_context.network = network
    curve_context.buses = (first, second)


def _attach_with_curve(
    curve_context: CurveContext, noun: str, name: str, attribute: str, points: str
) -> None:
    first, second = curve_context.buses
    if noun == "link":
        _attach(
            curve_context,
            "Link",
            name,
            bus0=first,
            bus1=second,
            **{attribute: _curve_payload(points)},
        )
    else:
        _attach(
            curve_context, noun.capitalize(), name, bus=first, **{attribute: _curve_payload(points)}
        )


@when(parsers.parse('a {noun:w} "{name}" is attached with an {attribute} curve of "{points}"'))
@when(parsers.parse('a {noun:w} "{name}" is attached with a {attribute} curve of "{points}"'))
def _(curve_context: CurveContext, noun: str, name: str, attribute: str, points: str) -> None:
    _attach_with_curve(curve_context, noun, name, attribute, points)


@then(parsers.parse('"{name}" is attached'))
def _(curve_context: CurveContext, name: str) -> None:
    assert curve_context.refusal is None, curve_context.refusal
    assert curve_context.attached is not None
    assert curve_context.attached.name == name


@then(parsers.parse('its {attribute} is held as a curve through "{points}"'))
def _(curve_context: CurveContext, attribute: str, points: str) -> None:
    component = curve_context.attached
    assert component is not None
    parameter = component.find_parameter(attribute)
    assert parameter is not None
    x_values, values = _expected_curve(points)
    assert normalise_held_value(parameter.x_values) == x_values
    assert normalise_held_value(parameter.values) == values


@then(parsers.parse("its {attribute} holds no single value"))
def _(curve_context: CurveContext, attribute: str) -> None:
    component = curve_context.attached
    assert component is not None
    assert getattr(component, attribute) is None


@when(parsers.parse('a {noun:w} is attached with a {attribute} curve of "{points}"'))
def _(curve_context: CurveContext, noun: str, attribute: str, points: str) -> None:
    first, _ = curve_context.buses
    if noun == "generator":
        _attach(
            curve_context,
            "Generator",
            "candidate",
            bus=first,
            **{attribute: _curve_payload(points)},
        )
    else:
        _attach(
            curve_context, noun.capitalize(), "candidate", **{attribute: _curve_payload(points)}
        )


@then("the attach is refused as an attribute that takes no curve")
def _(curve_context: CurveContext) -> None:
    refusal = curve_context.refusal
    assert isinstance(refusal, ValueShapeError), refusal
    assert any("takes no curve" in failure.message for failure in refusal.failures)


@then("the attach is refused as a breakpoint written twice")
def _(curve_context: CurveContext) -> None:
    refusal = curve_context.refusal
    assert isinstance(refusal, ValueShapeError), refusal
    assert any("written twice" in failure.message for failure in refusal.failures)


@then(parsers.parse('the refusal names the curve attribute "{attribute}"'))
def _(curve_context: CurveContext, attribute: str) -> None:
    refusal = curve_context.refusal
    assert isinstance(refusal, ValueShapeError), refusal
    assert [failure.attribute for failure in refusal.failures] == [attribute]


@given(parsers.parse("it has {count:d} timesteps"))
def _(curve_context: CurveContext, count: int) -> None:
    assert curve_context.network is not None
    curve_context.network.timesteps = tuple(f"t{index}" for index in range(count))


_DEFAULT_CURVE = ((0.0, 1.0), (0.5, 0.9))


@given(parsers.parse('a link "{name}" already attached with an {attribute} curve'))
def _(curve_context: CurveContext, name: str, attribute: str) -> None:
    first, second = curve_context.buses
    x_values, values = _DEFAULT_CURVE
    _attach(
        curve_context,
        "Link",
        name,
        bus0=first,
        bus1=second,
        **{attribute: dict(zip(x_values, values, strict=True))},
    )
    curve_context.curve = _DEFAULT_CURVE


@when(parsers.parse("a single {attribute} of {value:g} is written to it"))
def _(curve_context: CurveContext, attribute: str, value: float) -> None:
    network = curve_context.network
    component = curve_context.attached
    assert network is not None and component is not None
    try:
        network.set_parameter(
            component,
            Parameter(attribute=attribute, value_kind=ValueKind.CONSTANT, values=(value,)),
        )
    except Exception as refusal:  # noqa: BLE001 - the refusal is what a scenario asserts
        curve_context.refusal = refusal


@when(parsers.parse("a per-timestep {attribute} is written to it"))
def _(curve_context: CurveContext, attribute: str) -> None:
    network = curve_context.network
    component = curve_context.attached
    assert network is not None and component is not None
    values = tuple(0.1 * (index + 1) for index in range(len(network.timesteps)))
    try:
        network.set_parameter(component, Parameter(attribute=attribute, values=values))
    except Exception as refusal:  # noqa: BLE001 - the refusal is what a scenario asserts
        curve_context.refusal = refusal


@then("the write is refused because the attribute already holds a curve")
def _(curve_context: CurveContext) -> None:
    refusal = curve_context.refusal
    assert isinstance(refusal, ValueError), refusal
    assert not isinstance(refusal, InvalidComponentAttributesError), refusal
    assert "already holds a curve" in str(refusal)


@then(parsers.parse("its {attribute} is still the curve it held"))
def _(curve_context: CurveContext, attribute: str) -> None:
    component = curve_context.attached
    assert component is not None
    parameter = component.find_parameter(attribute)
    assert parameter is not None
    x_values, values = curve_context.curve
    assert normalise_held_value(parameter.x_values) == x_values
    assert normalise_held_value(parameter.values) == values


def _curve_pypsa_network(curve_context: CurveContext) -> pypsa.Network:
    if curve_context.pypsa_network is None:
        network = pypsa.Network(name="curve import")
        network.add("Bus", "z1")
        curve_context.pypsa_network = network
    return curve_context.pypsa_network


def _write_curve_file(curve_context: CurveContext, tmp_path: Path) -> None:
    """Write every curve recorded so far onto the network and export it.

    Called by each Given rather than once at the end: a curve's frame is padded to the
    longest curve in it, so the shape is only settled once the last Given has run.
    """
    network = _curve_pypsa_network(curve_context)
    for attribute, curves in curve_context.curve_entries.items():
        x_attribute = _X_ATTRIBUTE[attribute]
        columns = [pair for name in curves for pair in ((name, x_attribute), (name, attribute))]
        length = max(len(xs) for xs, _ in curves.values())
        rows = []
        for row in range(length):
            cells: list[float] = []
            for xs, ys in curves.values():
                cells += [xs[row], ys[row]] if row < len(xs) else [float("nan"), float("nan")]
            rows.append(cells)
        frame = pd.DataFrame(
            rows,
            index=pd.Index(range(length), name="breakpoint"),
            columns=pd.MultiIndex.from_tuples(columns, names=["name", "attribute"]),
        )
        network.components["Generator"].piecewise[attribute] = frame
    curve_context.path = tmp_path / "curves.nc"
    network.export_to_netcdf(str(curve_context.path))


def _record_curve(
    curve_context: CurveContext,
    attribute: str,
    name: str,
    x_values: tuple[float, ...],
    values: tuple[float, ...],
    tmp_path: Path,
) -> None:
    network = _curve_pypsa_network(curve_context)
    network.add("Generator", name, bus="z1", p_nom=100)
    curve_context.curve_entries.setdefault(attribute, {})[name] = (x_values, values)
    _write_curve_file(curve_context, tmp_path)


@given(
    parsers.parse(
        'a NetCDF file written by PyPSA whose generator "{name}" carries a {attribute} curve'
    )
)
def _(curve_context: CurveContext, name: str, attribute: str, tmp_path: Path) -> None:
    _record_curve(curve_context, attribute, name, (0.0, 1.0), (0.0, 75.0), tmp_path)


@given(
    parsers.parse(
        'a NetCDF file written by PyPSA whose generator "{name}" carries a {attribute} '
        "curve of {count:d} breakpoints"
    )
)
@given(
    parsers.parse('whose generator "{name}" carries a {attribute} curve of {count:d} breakpoints')
)
def _(curve_context: CurveContext, name: str, attribute: str, count: int, tmp_path: Path) -> None:
    x_values = tuple(float(index) for index in range(count))
    values = tuple(float(10 * (index + 1)) for index in range(count))
    _record_curve(curve_context, attribute, name, x_values, values, tmp_path)


@when("the curve file is passed to the file-import entrypoint")
def _(curve_context: CurveContext, caplog: pytest.LogCaptureFixture) -> None:
    assert curve_context.path is not None
    # PyPSA warns when it writes a curve whose first breakpoint spans zero width, and
    # that happens in the Given. A scenario asserts on what the import reported.
    caplog.clear()
    curve_context.network = Network.load_network_file(
        tz_ps_pypsa.FRAMEWORK_NAME, curve_context.path
    )
    curve_context.log_records = list(caplog.records)


@then(parsers.parse('"{name}" holds the {attribute} curve it was given'))
def _(curve_context: CurveContext, name: str, attribute: str) -> None:
    network = curve_context.network
    assert network is not None
    component = network.find_component("Generator", name)
    assert component is not None
    parameter = component.find_parameter(attribute)
    assert parameter is not None
    x_values, values = curve_context.curve_entries[attribute][name]
    assert normalise_held_value(parameter.x_values) == x_values
    assert normalise_held_value(parameter.values) == values


@then(parsers.parse('"{name}" reports no single {attribute}'))
def _(curve_context: CurveContext, name: str, attribute: str) -> None:
    network = curve_context.network
    assert network is not None
    component = network.find_component("Generator", name)
    assert component is not None
    assert getattr(component, attribute) is None


@then(parsers.parse('"{name}" holds a {attribute} curve of {count:d} breakpoints'))
def _(curve_context: CurveContext, name: str, attribute: str, count: int) -> None:
    network = curve_context.network
    assert network is not None
    component = network.find_component("Generator", name)
    assert component is not None
    parameter = component.find_parameter(attribute)
    assert parameter is not None
    expected_x, expected_y = curve_context.curve_entries[attribute][name]
    assert len(expected_x) == count
    assert normalise_held_value(parameter.x_values) == expected_x
    assert normalise_held_value(parameter.values) == expected_y


@given(
    parsers.parse(
        'a NetCDF file written by PyPSA whose generator "{name}" carries a {attribute} '
        "curve that does not rise"
    )
)
def _(curve_context: CurveContext, name: str, attribute: str, tmp_path: Path) -> None:
    # Not sorted first: the x values arrive in this row order, exactly as a
    # real curve read off a fork or an older writer would.
    _record_curve(curve_context, attribute, name, (0.0, 1.0, 0.5), (0.0, 50.0, 90.0), tmp_path)


@given(parsers.parse('whose generator "{name}" carries a {attribute} curve that does'))
def _(curve_context: CurveContext, name: str, attribute: str, tmp_path: Path) -> None:
    _record_curve(curve_context, attribute, name, (0.0, 1.0), (10.0, 75.0), tmp_path)


@then(parsers.parse('"{name}" holds no {attribute} curve'))
def _(curve_context: CurveContext, name: str, attribute: str) -> None:
    network = curve_context.network
    assert network is not None
    component = network.find_component("Generator", name)
    assert component is not None
    assert component.find_parameter(attribute) is None


@then(parsers.parse('the import reports "{name}" and the rule its curve broke'))
def _(curve_context: CurveContext, name: str) -> None:
    # The warning carries the component's name in its own field, never in its words.
    located = (
        NetworkFileWarning.find_in_log_record(record) for record in curve_context.log_records
    )
    assert any(
        warning is not None and warning.name == name and "increasing" in warning.message
        for warning in located
    )
