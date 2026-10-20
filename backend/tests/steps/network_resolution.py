from __future__ import annotations

import json
import re
import subprocess
from dataclasses import dataclass

import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentKey, VersionInfo

from tests.conftest import StubFramework
from tests.steps.attachments import AttachmentsContext, _start_composer
from tests.steps.solve_preflight import (
    STUB_FRAMEWORK,
    StubRunContext,
    build_stub_network,
    register,
    save_and_count,
    start_composer_with,
)
from tz_ps_composer import errors
from tz_ps_composer.dependencies import clear_dependencies
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

_DAY = "2030-01-01"
_SERIES = (10.0, 20.0, 30.0)


@dataclass
class ResolutionContext:
    network: Network | None = None
    saved: VersionInfo | None = None
    error: Exception | None = None
    timesteps_before: tuple[str, ...] = ()
    resolution_before: str | None = None
    series_before: object = None


@pytest.fixture
def resolution_context() -> ResolutionContext:
    return ResolutionContext()


def _held(context: ResolutionContext, attachments_context: AttachmentsContext) -> Network:
    """The network a step acts on: this feature's own, or the one attachments.feature's
    "a network on a stub framework" built."""
    network = context.network or attachments_context.network
    assert network is not None
    return network


def _hourly(count: int, day: str = _DAY, *, minutes: int = 60) -> tuple[str, ...]:
    return tuple(
        f"{day}T{(index * minutes) // 60:02d}:{(index * minutes) % 60:02d}:00"
        for index in range(count)
    )


def _parse_snapshots(phrase: str, held: tuple[str, ...]) -> tuple[str, ...]:
    if phrase == "the same snapshots":
        return held
    quoted = re.findall(r'"([^"]*)"', phrase)
    if quoted:
        return tuple(quoted)
    dated = re.match(r"(?:snapshots at )?(?:(?P<day>\d{4}-\d{2}-\d{2}) )?(?P<times>.*)$", phrase)
    assert dated is not None, phrase
    day = dated["day"] or _DAY
    times = re.findall(r"\d{2}:\d{2}", dated["times"])
    return tuple(f"{day}T{time}:00" for time in times)


def _remember(context: ResolutionContext, network: Network) -> None:
    context.timesteps_before = network.timesteps
    context.resolution_before = network.resolution
    context.series_before = network.model.find_value(
        ComponentKey(component_type="Generator", name="g"), "p_max_pu"
    )


def _start_stub(stub_run_context: StubRunContext, monkeypatch: pytest.MonkeyPatch) -> None:
    stub_run_context.solvers.add_solver(stub_run_context.solver)
    start_composer_with(stub_run_context.solvers, monkeypatch)
    register(StubFramework(STUB_FRAMEWORK), monkeypatch)


def _build_saved(
    context: ResolutionContext,
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
    timesteps: tuple[str, ...],
    *,
    with_series: bool = True,
    resolution: str | None = None,
) -> Network:
    _start_stub(stub_run_context, monkeypatch)
    network = build_stub_network(stub_run_context, timesteps, with_series=with_series)
    if resolution is not None:
        network.set_time_axis(timesteps, resolution=resolution)
    save_and_count(stub_run_context)
    context.network = network
    _remember(context, network)
    return network


def _load_saved(context: ResolutionContext, network: Network) -> Network:
    assert context.saved is not None
    return Project.get(network.project_name).get_network(
        network.name, version_id=context.saved.version_id
    )


# -- Given -------------------------------------------------------------------


@given(
    'a network on a stub framework with a time axis of 48 snapshots and resolution "PT30M", saved'
)
def _(
    resolution_context: ResolutionContext,
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _build_saved(
        resolution_context,
        stub_run_context,
        monkeypatch,
        _hourly(48, minutes=30),
        resolution="PT30M",
    )


@given(
    'a saved network on a stub framework with resolution "PT30M" and a stub solver that '
    "records its input handover"
)
def _(
    resolution_context: ResolutionContext,
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _build_saved(
        resolution_context,
        stub_run_context,
        monkeypatch,
        _hourly(3, minutes=30),
        resolution="PT30M",
    )


@given(
    "a saved network on a stub framework with snapshots at 00:00, 01:00 and 02:00 and no resolution"
)
def _(
    resolution_context: ResolutionContext,
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _build_saved(resolution_context, stub_run_context, monkeypatch, _hourly(3))


@given(
    'a saved network on a stub framework with timesteps "low", "mid" and "high" and no resolution'
)
def _(
    resolution_context: ResolutionContext,
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _build_saved(resolution_context, stub_run_context, monkeypatch, ("low", "mid", "high"))


@given("a stub solver that records its input handover")
def _(stub_run_context: StubRunContext) -> None:
    held = stub_run_context.solvers.get_solver(STUB_FRAMEWORK)
    assert held is stub_run_context.solver


@given("a network on a stub framework with an hourly time axis and no resolution")
def _(
    resolution_context: ResolutionContext,
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _start_stub(stub_run_context, monkeypatch)
    resolution_context.network = build_stub_network(stub_run_context, _hourly(3))
    _remember(resolution_context, resolution_context.network)


@given("a network on a stub framework with no series")
def _(
    resolution_context: ResolutionContext,
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _start_stub(stub_run_context, monkeypatch)
    resolution_context.network = build_stub_network(
        stub_run_context, ("t0", "t1", "t2"), with_series=False
    )


@given(
    "a saved network on a stub framework with snapshots at 2030-01-01 00:00, 01:00 and 02:00 "
    "and one input series of 10, 20 and 30"
)
def _(
    resolution_context: ResolutionContext,
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    network = _build_saved(resolution_context, stub_run_context, monkeypatch, _hourly(3))
    network.update_component("Generator", "g", set={"p_max_pu": list(_SERIES)})
    network.save(title="set the series")
    _remember(resolution_context, network)


@given(
    "a saved network on a stub framework with snapshots at 00:00 and 01:00, no resolution and "
    "one input series"
)
def _(
    resolution_context: ResolutionContext,
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _build_saved(resolution_context, stub_run_context, monkeypatch, _hourly(2))


@given(
    'a saved network on a stub framework with no series, no resolution and the timesteps "t0" '
    'and "t1"'
)
def _(
    resolution_context: ResolutionContext,
    stub_run_context: StubRunContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _build_saved(resolution_context, stub_run_context, monkeypatch, ("t0", "t1"), with_series=False)


@given("a saved PyPSA network with three hourly snapshots and no resolution")
def _(attachments_context: AttachmentsContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _start_composer(attachments_context, monkeypatch)
    Project.create("p")
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "p"
    network.set_timesteps(_hourly(3))
    network.add_component("Bus", "b")
    network.add_component("Generator", "g", bus="b", marginal_cost=10.0)
    attachments_context.saved = network.save(title="three hourly snapshots")


# -- When --------------------------------------------------------------------


@when(parsers.parse('the modeller sets the time axis with resolution "{resolution}" and saves'))
def _(
    resolution_context: ResolutionContext,
    attachments_context: AttachmentsContext,
    resolution: str,
) -> None:
    network = _held(resolution_context, attachments_context)
    network.set_time_axis(_hourly(len(network.timesteps)), resolution=resolution)
    resolution_context.saved = network.save(title="set the resolution")


@when(
    parsers.re(
        r"the modeller sets the time axis to (?P<snapshots>.+) with resolution "
        r'"(?P<resolution>[^"]*)"(?P<rest>(?: and saves| in Python)?)$'
    )
)
def _(
    resolution_context: ResolutionContext,
    attachments_context: AttachmentsContext,
    snapshots: str,
    resolution: str,
    rest: str,
) -> None:
    network = _held(resolution_context, attachments_context)
    _remember(resolution_context, network)
    try:
        network.set_time_axis(_parse_snapshots(snapshots, network.timesteps), resolution=resolution)
        if rest == " and saves":
            resolution_context.saved = network.save(title="set the time axis")
    except Exception as error:
        resolution_context.error = error


@when("Composer is stopped and started again and the network is loaded")
def _(resolution_context: ResolutionContext) -> None:
    network = resolution_context.network
    assert network is not None
    clear_dependencies()
    resolution_context.network = Project.get(network.project_name).get_network(network.name)


@when(parsers.parse("the modeller sets its timesteps to {labels} with no resolution"))
def _(resolution_context: ResolutionContext, labels: str) -> None:
    network = resolution_context.network
    assert network is not None
    network.set_time_axis(re.findall(r'"([^"]*)"', labels))


# -- Then --------------------------------------------------------------------


@then(parsers.parse('the saved version reads back the resolution "{resolution}"'))
def _(
    resolution_context: ResolutionContext,
    attachments_context: AttachmentsContext,
    resolution: str,
) -> None:
    loaded = _load_saved(resolution_context, _held(resolution_context, attachments_context))
    assert loaded.resolution == resolution


@then("the setter refuses it")
def _(resolution_context: ResolutionContext) -> None:
    assert isinstance(resolution_context.error, errors.TimeAxisRefusedError), repr(
        resolution_context.error
    )


@then(parsers.parse('the setter refuses it, naming "{value}"'))
def _(resolution_context: ResolutionContext, value: str) -> None:
    error = resolution_context.error
    assert isinstance(error, errors.TimeAxisRefusedError), repr(error)
    assert isinstance(error, ValueError)
    assert repr(value) in str(error), str(error)


@then("the network's time axis is unchanged")
def _(resolution_context: ResolutionContext, attachments_context: AttachmentsContext) -> None:
    network = _held(resolution_context, attachments_context)
    assert network.timesteps == resolution_context.timesteps_before


@then("the network's time axis and resolution are unchanged")
def _(resolution_context: ResolutionContext, attachments_context: AttachmentsContext) -> None:
    network = _held(resolution_context, attachments_context)
    assert network.timesteps == resolution_context.timesteps_before
    assert network.resolution == resolution_context.resolution_before


@then(parsers.parse('the network\'s resolution is "{resolution}"'))
def _(resolution_context: ResolutionContext, resolution: str) -> None:
    assert resolution_context.network is not None
    assert resolution_context.network.resolution == resolution


@then(
    parsers.parse(
        'the input handover document holds the resolution "{resolution}" beside its timesteps'
    )
)
def _(stub_run_context: StubRunContext, resolution: str) -> None:
    (document,) = stub_run_context.solver.documents
    assert document.get("resolution") == resolution, document.get("resolution")
    assert document["timesteps"] == list(_hourly(3, minutes=30))


@then(parsers.parse('the input handover document holds the resolution "{resolution}"'))
def _(stub_run_context: StubRunContext, resolution: str) -> None:
    (document,) = stub_run_context.solver.documents
    assert document.get("resolution") == resolution, document.get("resolution")


@then("the input handover document holds no resolution")
def _(stub_run_context: StubRunContext) -> None:
    (document,) = stub_run_context.solver.documents
    assert "resolution" not in document, document.get("resolution")


@then("the stub solver is called")
def _(stub_run_context: StubRunContext) -> None:
    assert stub_run_context.solver.called.is_set()


@then('the stored version document holds no "resolution" key')
def _(attachments_context: AttachmentsContext) -> None:
    assert attachments_context.saved is not None
    commit = str(attachments_context.saved.version_id)
    names = subprocess.run(
        ["git", "ls-tree", "--name-only", commit],
        cwd=attachments_context.root,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.split()
    (name,) = [held for held in names if held.endswith(".json")]
    document = json.loads(
        subprocess.run(
            ["git", "cat-file", "-p", f"{commit}:{name}"],
            cwd=attachments_context.root,
            check=True,
            capture_output=True,
            text=True,
        ).stdout
    )
    assert document["name"] == "n"
    assert document["timesteps"] == list(_hourly(3))
    assert "resolution" not in document, document["resolution"]


@then(parsers.parse("the network's timesteps are {labels}, in that order"))
def _(resolution_context: ResolutionContext, labels: str) -> None:
    assert resolution_context.network is not None
    assert resolution_context.network.timesteps == tuple(re.findall(r'"([^"]*)"', labels))


@then("its resolution is unset")
def _(resolution_context: ResolutionContext) -> None:
    assert resolution_context.network is not None
    assert resolution_context.network.resolution is None


@then("the series reads 10, 20 and 30 on the new snapshots")
def _(resolution_context: ResolutionContext) -> None:
    assert resolution_context.error is None, repr(resolution_context.error)
    network = resolution_context.network
    assert network is not None
    assert network.timesteps == _hourly(3, "2030-02-01")
    key = ComponentKey(component_type="Generator", name="g")
    assert network.model.find_value(key, "p_max_pu") == _SERIES


@then("the change is refused because the network holds an input series, and the axis is unchanged")
def _(resolution_context: ResolutionContext) -> None:
    assert isinstance(resolution_context.error, errors.TimestepsHaveSeriesError), repr(
        resolution_context.error
    )
    assert resolution_context.network is not None
    assert resolution_context.network.timesteps == resolution_context.timesteps_before


@then(
    parsers.parse(
        'the save succeeds and the saved version reads back the resolution "{resolution}"'
    )
)
def _(resolution_context: ResolutionContext, resolution: str) -> None:
    assert resolution_context.error is None, repr(resolution_context.error)
    assert resolution_context.network is not None
    assert _load_saved(resolution_context, resolution_context.network).resolution == resolution


@then("the series is unchanged")
def _(resolution_context: ResolutionContext) -> None:
    assert resolution_context.network is not None
    loaded = _load_saved(resolution_context, resolution_context.network)
    key = ComponentKey(component_type="Generator", name="g")
    assert resolution_context.series_before is not None
    assert loaded.model.find_value(key, "p_max_pu") == resolution_context.series_before


@then(
    parsers.parse(
        'the network\'s timesteps are still "{first}" and "{second}", and its resolution is unset'
    )
)
def _(resolution_context: ResolutionContext, first: str, second: str) -> None:
    network = resolution_context.network
    assert network is not None
    assert network.timesteps == (first, second)
    assert network.resolution is None
    stored = Project.get(network.project_name).get_network(network.name)
    assert stored.timesteps == (first, second)
    assert stored.resolution is None
