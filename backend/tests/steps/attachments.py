from __future__ import annotations

import base64
import json
import re
import subprocess
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import pytest
import tz_ps_models.framework as framework_registry
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import AttachmentsTooLargeError, WarehouseKind
from tz_ps_models import (
    OBJECTIVE,
    CustomConstraint,
    Framework,
    NetworkKey,
    VersionInfo,
)
from tz_ps_models.errors import (
    InvalidAttachmentNameError,
    ModelsError,
    UnsupportedFrameworkWarning,
)
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import FailureReason, SolveError, SolverRegistry
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.conftest import StubFramework
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies, get_warehouse
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

_PROJECT = "p"
_NETWORK = "n"
_FRAMEWORK = "stub"
_ATTACHMENT = "stub/blob.bin"
_PAYLOAD = b"opaque carried bytes, kept beside the document " * 4

_KINDS = {"git": WarehouseKind.GIT, "JSON": WarehouseKind.NON_VERSIONED}


class _ConstrainedStubFramework(StubFramework):
    @property
    def supports_constraints(self) -> bool:
        return True


@dataclass
class AttachmentsContext:
    root: Path
    kind: WarehouseKind = WarehouseKind.GIT
    cap: int | None = None
    network: Network | None = None
    data: bytes = b""
    saved: VersionInfo | None = None
    result: Network | None = None
    loaded: dict[str, bytes] = field(default_factory=dict)
    versions_before: int = 0
    error: Exception | None = None
    outcome: str = "succeeded"


@pytest.fixture
def attachments_context(tmp_path: Path) -> AttachmentsContext:
    return AttachmentsContext(root=tmp_path / "root")


def _start_composer(context: AttachmentsContext, monkeypatch: pytest.MonkeyPatch) -> None:
    storage: dict[str, object] = {
        "root_path": str(context.root),
        "warehouse_kind": context.kind.value,
    }
    if context.cap is not None:
        storage["attachment_cap_bytes"] = context.cap
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()


def _register_stub(monkeypatch: pytest.MonkeyPatch) -> Framework:
    stub = _ConstrainedStubFramework(_FRAMEWORK)
    monkeypatch.setitem(framework_registry._frameworks, stub.normalised_name, stub)
    return stub


def _build_network(context: AttachmentsContext, monkeypatch: pytest.MonkeyPatch) -> Network:
    _register_stub(monkeypatch)
    if not Project.build_default_factory().has_project(_PROJECT):
        Project.create(_PROJECT)
    network = Network(name=_NETWORK, framework=_FRAMEWORK)
    network.project_name = _PROJECT
    network.set_timesteps(["t0", "t1", "t2"])
    network.add_component("Bus", "b", v_nom=1.0)
    network.add_component("Generator", "g", bus="b", p_max_pu=[0.1, 0.2, 0.3])
    context.network = network
    return network


def _network(context: AttachmentsContext) -> Network:
    assert context.network is not None
    return context.network


def _attach(context: AttachmentsContext, name: str, data: bytes) -> None:
    _network(context).model.attachments = {name: data}
    context.data = data


def _load_current() -> Network:
    return Project.get(_PROJECT).get_network(_NETWORK)


def _load_saved(context: AttachmentsContext) -> Network:
    assert context.saved is not None
    return Project.get(_PROJECT).get_network(_NETWORK, version_id=context.saved.version_id)


def _run_git(root: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=root, check=True, capture_output=True, text=True
    ).stdout


def _assert_holds_the_attachment(network: Network, name: str, data: bytes) -> None:
    assert dict(network.model.attachments) == {name: data}


# -- Given -------------------------------------------------------------------


@given(
    parsers.parse(
        'a {kind} warehouse and a network on a stub framework with an attachment "{name}" '
        "holding the 256 bytes 0x00 to 0xff"
    )
)
def _(
    attachments_context: AttachmentsContext,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    name: str,
) -> None:
    attachments_context.kind = _KINDS[kind]
    _start_composer(attachments_context, monkeypatch)
    _build_network(attachments_context, monkeypatch)
    _attach(attachments_context, name, bytes(range(256)))


@given(
    parsers.parse(
        'a {kind} warehouse and a network on a stub framework with an attachment "{name}"'
    )
)
def _(
    attachments_context: AttachmentsContext,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    name: str,
) -> None:
    attachments_context.kind = _KINDS[kind]
    _start_composer(attachments_context, monkeypatch)
    _build_network(attachments_context, monkeypatch)
    _attach(attachments_context, name, _PAYLOAD)


@given(parsers.parse('a saved network on a stub framework with an attachment "{name}"'))
def _(attachments_context: AttachmentsContext, monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    _start_composer(attachments_context, monkeypatch)
    network = _build_network(attachments_context, monkeypatch)
    _attach(attachments_context, name, _PAYLOAD)
    attachments_context.saved = network.save(title="with an attachment")


@given(parsers.parse('a network saved on framework "{framework}" with an attachment "{name}"'))
def _(
    attachments_context: AttachmentsContext,
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    name: str,
) -> None:
    assert framework == _FRAMEWORK
    _start_composer(attachments_context, monkeypatch)
    network = _build_network(attachments_context, monkeypatch)
    _attach(attachments_context, name, _PAYLOAD)
    attachments_context.saved = network.save(title="with an attachment")


@given(parsers.parse('a Composer in which "{framework}" is registered as unsupported'))
def _(
    attachments_context: AttachmentsContext,
    monkeypatch: pytest.MonkeyPatch,
    unregister_framework: Callable[[str], None],
    framework: str,
) -> None:
    _start_composer(attachments_context, monkeypatch)
    unregister_framework(framework)
    with pytest.warns(UnsupportedFrameworkWarning):
        Framework.register_unsupported(framework)
    assert not isinstance(Framework.get(framework), StubFramework)


@given(parsers.parse("a stub solver whose run ends {outcome}"))
def _(attachments_context: AttachmentsContext, outcome: str) -> None:
    attachments_context.outcome = outcome


@given(
    "a git warehouse written by the Composer release before this change, holding a PyPSA network"
)
def _(attachments_context: AttachmentsContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _start_composer(attachments_context, monkeypatch)
    Project.create(_PROJECT)
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = _PROJECT
    network.add_component("Bus", "b")
    network.add_component("Generator", "g", bus="b", marginal_cost=10.0)
    saved = network.save(title="before attachments")
    # The layout the previous release wrote: the document and nothing else in the tree.
    assert _run_git(attachments_context.root, "ls-tree", "--name-only", str(saved.version_id))
    assert (
        "attachments"
        not in _run_git(
            attachments_context.root, "ls-tree", "--name-only", str(saved.version_id)
        ).split()
    )
    clear_dependencies()


@given(
    parsers.parse(
        "a carried data cap of {cap:d} bytes and a saved network on a stub framework "
        "with no attachment"
    )
)
def _(attachments_context: AttachmentsContext, monkeypatch: pytest.MonkeyPatch, cap: int) -> None:
    attachments_context.cap = cap
    _start_composer(attachments_context, monkeypatch)
    network = _build_network(attachments_context, monkeypatch)
    attachments_context.saved = network.save(title="no attachment")
    attachments_context.versions_before = len(network.list_versions())


@given("a network on a stub framework")
def _(attachments_context: AttachmentsContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _start_composer(attachments_context, monkeypatch)
    _build_network(attachments_context, monkeypatch)


@given(
    parsers.parse(
        "a network on a stub framework with an attachment of {size:d} bytes, saved under a "
        "carried data cap of {cap:d} bytes"
    )
)
def _(
    attachments_context: AttachmentsContext,
    monkeypatch: pytest.MonkeyPatch,
    size: int,
    cap: int,
) -> None:
    attachments_context.cap = cap
    _start_composer(attachments_context, monkeypatch)
    network = _build_network(attachments_context, monkeypatch)
    _attach(attachments_context, _ATTACHMENT, bytes(index % 251 for index in range(size)))
    attachments_context.saved = network.save(title="with an attachment")


@given(parsers.parse("Composer started again with a carried data cap of {cap:d} bytes"))
def _(attachments_context: AttachmentsContext, monkeypatch: pytest.MonkeyPatch, cap: int) -> None:
    attachments_context.cap = cap
    _start_composer(attachments_context, monkeypatch)


# -- When --------------------------------------------------------------------


@when("the network is saved and Composer is stopped and started again")
def _(attachments_context: AttachmentsContext) -> None:
    attachments_context.saved = _network(attachments_context).save(title="with an attachment")
    clear_dependencies()


@when("the network is saved")
def _(attachments_context: AttachmentsContext) -> None:
    attachments_context.saved = _network(attachments_context).save(title="with an attachment")


def _set_bus_voltage_and_save(context: AttachmentsContext) -> None:
    network = _load_current()
    network.update_component("Bus", "b", set={"v_nom": 2.0})
    context.saved = network.save(title="edit the bus")


def _patch_series(context: AttachmentsContext) -> None:
    body = {"generators": {"p_max_pu": {"g": [0.4, 0.5, 0.6]}}}
    context.saved = (
        Project.get(_PROJECT)
        .write_series(_NETWORK, [json.dumps(body).encode("utf-8")], title="patch a series")
        .version
    )


def _slice_time_axis(context: AttachmentsContext) -> None:
    context.saved = (
        Project.get(_PROJECT)
        .slice_timesteps(_NETWORK, ["t0", "t1"], title="keep two timesteps")
        .version
    )


def _change_constraint(context: AttachmentsContext) -> None:
    constraints = [CustomConstraint(name="cap", expression="sum(Generator.p_nom) <= 100")]
    context.saved = Project.get(_PROJECT).update_constraints(
        _NETWORK, constraints, title="add a constraint"
    )


def _rename_the_project(context: AttachmentsContext) -> None:
    Project.get(_PROJECT).rename("renamed")
    context.result = Project.get("renamed").get_network(_NETWORK)


def _copy(context: AttachmentsContext) -> None:
    Project.create("other")
    Project.get(_PROJECT).copy_network(_NETWORK, to_project="other", to_name=_NETWORK)
    context.result = Project.get("other").get_network(_NETWORK)


def _restore(context: AttachmentsContext) -> None:
    held = context.saved
    assert held is not None
    network = _load_current()
    network.model.attachments = {}
    network.save(title="drop the attachment")
    assert dict(_load_current().model.attachments) == {}
    context.saved = Project.get(_PROJECT).restore_version(_NETWORK, held.version_id)


_CHANGES: dict[str, Callable[[AttachmentsContext], None]] = {
    "sets a component attribute and saves": _set_bus_voltage_and_save,
    "patches a series and saves": _patch_series,
    "slices the time axis and saves": _slice_time_axis,
    "changes a constraint and saves": _change_constraint,
    "renames the network's project": _rename_the_project,
    "copies the network into another project": _copy,
    "restores an earlier version that held the attachment": _restore,
}


@when(parsers.re(f"the modeller (?P<change>{'|'.join(map(re.escape, _CHANGES))})"))
def _(attachments_context: AttachmentsContext, change: str) -> None:
    previous = attachments_context.saved
    _CHANGES[change](attachments_context)
    if attachments_context.result is None:
        assert attachments_context.saved is not previous
        attachments_context.result = _load_saved(attachments_context)


@when("the modeller sets one of the network's attributes and saves")
def _(attachments_context: AttachmentsContext) -> None:
    try:
        _set_bus_voltage_and_save(attachments_context)
    except Exception as error:
        attachments_context.error = error


class _OutcomeSolver:
    framework = _FRAMEWORK

    def __init__(self, outcome: str) -> None:
        self._outcome = outcome

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        if self._outcome == 'with failure reason "infeasible"':
            raise SolveError(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        if self._outcome == 'with failure reason "solver_error"':
            raise SolveError(FailureReason.SOLVER_ERROR, detail="the solver stopped")
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.0})


@when("the modeller submits a run and polls it to completion")
def _(attachments_context: AttachmentsContext, build_durable_runner: BuildDurableRunner) -> None:
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solvers.add_solver(_OutcomeSolver(attachments_context.outcome))
    runner = build_durable_runner(solvers)
    run = _load_current().solve(runner=runner)
    runner.build_attempt_completion(run.run_id).future.result(timeout=TIMEOUT_SECONDS)
    output = runner.runs.get(run.run_id).output_version_id
    assert output is not None
    attachments_context.result = Project.get(_PROJECT).get_network(_NETWORK, version_id=output)


@when("the modeller sets a generator's marginal cost and saves")
def _(attachments_context: AttachmentsContext) -> None:
    network = _load_current()
    attachments_context.loaded = dict(network.model.attachments)
    network.update_component("Generator", "g", set={"marginal_cost": 12.0})
    attachments_context.saved = network.save(title="edit the cost")


@when(parsers.parse('the modeller adds an attachment "{name}" of {size:d} bytes and saves'))
def _(attachments_context: AttachmentsContext, name: str, size: int) -> None:
    network = _load_current()
    network.model.attachments = {name: b"x" * size}
    try:
        network.save(title="add an attachment")
    except Exception as error:
        attachments_context.error = error


@when(parsers.parse('the modeller adds an attachment named "{name}" and saves'))
def _(attachments_context: AttachmentsContext, name: str) -> None:
    try:
        _attach(attachments_context, name, _PAYLOAD)
        attachments_context.saved = _network(attachments_context).save(title="add an attachment")
    except ModelsError as error:
        attachments_context.error = error


@when(parsers.parse('the modeller adds attachments named "{first}" and "{second}" and saves'))
def _(attachments_context: AttachmentsContext, first: str, second: str) -> None:
    try:
        _network(attachments_context).model.attachments = {first: _PAYLOAD, second: _PAYLOAD}
        attachments_context.saved = _network(attachments_context).save(title="add attachments")
    except ModelsError as error:
        attachments_context.error = error


# -- Then --------------------------------------------------------------------


@then(
    parsers.parse(
        'the saved version reads back the attachment "{name}" with the same {size:d} bytes'
    )
)
def _(attachments_context: AttachmentsContext, name: str, size: int) -> None:
    loaded = _load_saved(attachments_context)
    assert len(attachments_context.data) == size
    _assert_holds_the_attachment(loaded, name, attachments_context.data)


def _read_git_document(context: AttachmentsContext) -> str:
    assert context.saved is not None
    commit = str(context.saved.version_id)
    names = _run_git(context.root, "ls-tree", "--name-only", commit).split()
    documents = [name for name in names if name.endswith(".json")]
    assert len(documents) == 1, names
    return _run_git(context.root, "cat-file", "-p", f"{commit}:{documents[0]}")


def _find_json_record(context: AttachmentsContext) -> Path:
    records = list((context.root / "projects").rglob("network.json"))
    assert len(records) == 1, records
    return records[0]


@then(parsers.parse("the attachment is stored {where}"))
def _(attachments_context: AttachmentsContext, where: str) -> None:
    if attachments_context.kind is WarehouseKind.GIT:
        assert where.startswith("at attachments/stub/blob.bin in the version's tree")
        assert attachments_context.saved is not None
        commit = str(attachments_context.saved.version_id)
        stored = subprocess.run(
            ["git", "cat-file", "-p", f"{commit}:attachments/{_ATTACHMENT}"],
            cwd=attachments_context.root,
            check=True,
            capture_output=True,
        ).stdout
        assert stored == _PAYLOAD
        _read_git_document(attachments_context)
        return
    assert where == "as a file beside the network's JSON file"
    record = _find_json_record(attachments_context)
    found = [
        path
        for path in record.parent.rglob("*")
        if path.is_file() and path.relative_to(record.parent).as_posix().endswith(_ATTACHMENT)
    ]
    assert len(found) == 1, found
    assert found[0].read_bytes() == _PAYLOAD


@then(
    "the stored version document holds neither the attachment's bytes nor a base64 encoding of them"
)
def _(attachments_context: AttachmentsContext) -> None:
    if attachments_context.kind is WarehouseKind.GIT:
        document = _read_git_document(attachments_context)
    else:
        document = _find_json_record(attachments_context).read_text(encoding="utf-8")
    assert document
    assert f'"name": "{_NETWORK}"' in document
    assert _PAYLOAD.decode("ascii") not in document
    assert base64.b64encode(_PAYLOAD).decode("ascii") not in document
    assert base64.b64encode(_PAYLOAD[1:]).decode("ascii")[4:40] not in document


@then(parsers.parse('the version that results holds the attachment "{name}" with the same bytes'))
def _(attachments_context: AttachmentsContext, name: str) -> None:
    assert attachments_context.result is not None
    _assert_holds_the_attachment(attachments_context.result, name, _PAYLOAD)


@then(parsers.parse('the new version holds the attachment "{name}" with the same bytes'))
def _(attachments_context: AttachmentsContext, name: str) -> None:
    assert attachments_context.error is None, repr(attachments_context.error)
    _assert_holds_the_attachment(_load_saved(attachments_context), name, _PAYLOAD)


@then(
    parsers.parse(
        'the version published from the run holds the attachment "{name}" with the same bytes'
    )
)
def _(attachments_context: AttachmentsContext, name: str) -> None:
    assert attachments_context.result is not None
    _assert_holds_the_attachment(attachments_context.result, name, _PAYLOAD)


@then("every input attribute of the published version equals the submitted version's")
def _(attachments_context: AttachmentsContext) -> None:
    assert attachments_context.result is not None
    submitted = _load_saved(attachments_context)
    published = attachments_context.result
    assert published.version != submitted.version
    assert published.components == submitted.components
    assert published.timesteps == submitted.timesteps


@then("the network had no attachment when it loaded")
def _(attachments_context: AttachmentsContext) -> None:
    assert attachments_context.loaded == {}


@then("the new version holds the edited cost and no attachment")
def _(attachments_context: AttachmentsContext) -> None:
    saved = _load_saved(attachments_context)
    assert saved.build_frame("Generator").loc["g", "marginal_cost"] == 12.0
    assert dict(saved.model.attachments) == {}
    assert attachments_context.saved is not None
    assert (
        "attachments"
        not in _run_git(
            attachments_context.root,
            "ls-tree",
            "--name-only",
            str(attachments_context.saved.version_id),
        ).split()
    )


@then(
    parsers.parse(
        "the save is refused and names the total size of {total:d} bytes and the cap of "
        "{cap:d} bytes"
    )
)
def _(attachments_context: AttachmentsContext, total: int, cap: int) -> None:
    error = attachments_context.error
    assert isinstance(error, AttachmentsTooLargeError), repr(error)
    assert error.total_bytes == total
    assert error.cap_bytes == cap
    assert f"{total} bytes" in str(error)
    assert f"{cap} bytes" in str(error)


@then("no new version of the network is written")
def _(attachments_context: AttachmentsContext) -> None:
    key = NetworkKey(project=_PROJECT, name=_NETWORK)
    assert len(get_warehouse().networks.list_versions(key)) == attachments_context.versions_before
    current = get_warehouse().networks.get_record(key).version.version_id
    assert attachments_context.saved is not None
    assert current == attachments_context.saved.version_id


@then("the save succeeds and the attachment reads back under that name")
def _(attachments_context: AttachmentsContext) -> None:
    assert attachments_context.error is None, repr(attachments_context.error)
    clear_dependencies()
    _assert_holds_the_attachment(_load_current(), "sienna/carried.json", _PAYLOAD)


@then(parsers.parse('the attachment is refused, naming "{name}"'))
def _(attachments_context: AttachmentsContext, name: str) -> None:
    assert isinstance(attachments_context.error, InvalidAttachmentNameError), repr(
        attachments_context.error
    )
    assert repr(name) in str(attachments_context.error)
    assert dict(_network(attachments_context).model.attachments) == {}
    assert not Project.get(_PROJECT).has_network(_NETWORK)


@then("the save succeeds")
def _(attachments_context: AttachmentsContext) -> None:
    assert attachments_context.error is None, repr(attachments_context.error)


@then("the new version holds the attachment with the same bytes")
def _(attachments_context: AttachmentsContext) -> None:
    _assert_holds_the_attachment(
        _load_saved(attachments_context), _ATTACHMENT, attachments_context.data
    )
