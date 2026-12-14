from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import cast

from tz_ps_datawarehouse import WorkflowRunStore
from tz_ps_models import AuthoringStep, NetworkRef, SavedStepOutput, UnpinnedNetworkError

from tz_ps_conductor import Network
from tz_ps_conductor.project import ProjectFactory, run_in_project
from tz_ps_workflow.errors import SaveTargetError

SAVE_TITLE = "save from a workflow run"


@dataclass(frozen=True)
class SaveTarget:
    """Exactly one of the two references, and the title the version takes."""

    as_new_version_of: NetworkRef | None = None
    as_new_network: NetworkRef | None = None
    title: str = SAVE_TITLE


def save_step_network(
    net: Network, target: SaveTarget, authored_by: AuthoringStep, projects: ProjectFactory
) -> NetworkRef:
    """Saves ``net`` through ``projects`` and answers the version it saved. A replay answers
    the version the first save wrote, by the rule of ``Project.save_step_version`` and
    ``Project.save_network_as``. The caller records the save with ``record_step_save``, and
    chooses what a row that cannot be written costs."""
    return _save(net, target, authored_by, projects)


def validate_save_target(target: SaveTarget) -> None:
    """Called before the output is read, so a call that names both references or neither
    costs no read."""
    named = [target.as_new_version_of, target.as_new_network]
    if sum(reference is not None for reference in named) != 1:
        raise SaveTargetError(
            "a save takes exactly one of as_new_version_of and as_new_network: name the "
            "network it writes a new version of, or the network it writes for the first time"
        )


def _save(
    net: Network, target: SaveTarget, authored_by: AuthoringStep, projects: ProjectFactory
) -> NetworkRef:
    validate_save_target(target)
    if target.as_new_version_of is not None:
        return _save_as_new_version(net, target, authored_by, projects)
    return _save_as_new_network(net, target, authored_by, projects)


def _save_as_new_version(
    net: Network, target: SaveTarget, authored_by: AuthoringStep, projects: ProjectFactory
) -> NetworkRef:
    base = cast(NetworkRef, target.as_new_version_of)
    if base.version_id is None:
        raise UnpinnedNetworkError(
            f"as_new_version_of names {base.name!r} with no version, so the save has no version "
            "to build on"
        )
    info = projects.get(base.project).save_step_version(
        net,
        base.name,
        parent_version_id=base.version_id,
        title=target.title,
        authored_by=authored_by,
    )
    return base.model_copy(update={"version_id": info.version_id})


def _save_as_new_network(
    net: Network, target: SaveTarget, authored_by: AuthoringStep, projects: ProjectFactory
) -> NetworkRef:
    new_network = cast(NetworkRef, target.as_new_network)
    if new_network.version_id is not None:
        raise SaveTargetError(
            f"as_new_network names the version {new_network.version_id!r}, and a new network "
            "has none; to write a new version of that network, name it as_new_version_of "
            "instead"
        )
    info = run_in_project(
        projects,
        new_network.project,
        lambda project: project.save_network_as(
            net, new_network.name, title=target.title, authored_by=authored_by
        ),
    )
    return new_network.model_copy(update={"version_id": info.version_id})


def record_step_save(
    saved: NetworkRef, authored_by: AuthoringStep, store: WorkflowRunStore
) -> None:
    """Called after the warehouse write, so a process that stops between the two leaves no
    row; a replay of the save writes the row then."""
    request = store.get(authored_by.workflow_run_id).request
    store.record_saved_step_output(
        SavedStepOutput(
            workflow_run_id=authored_by.workflow_run_id,
            step_key=authored_by.step_key,
            project=request.project,
            workflow_name=request.workflow_name,
            workflow_version_id=request.workflow_version_id,
            network=saved,
            saved_at=datetime.now(UTC),
        )
    )


def build_pinned_reference(base: NetworkRef, projects: ProjectFactory) -> NetworkRef:
    """A save from outside a run takes the version that is current when it starts, because
    no run pinned the reference. It reads the record, not the network, so a network with a
    year of hourly results costs no load of its series."""
    if base.version_id is not None:
        return base
    record = projects.get(base.project).get_network_record(base.name)
    return base.model_copy(update={"version_id": record.version.version_id})
