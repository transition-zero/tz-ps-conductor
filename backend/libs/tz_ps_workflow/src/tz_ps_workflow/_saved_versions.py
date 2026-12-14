from __future__ import annotations

from collections.abc import Sequence

from tz_ps_datawarehouse import SavedProjectSpan, SavedStepOutputFilter, Warehouse, WorkflowRunStore
from tz_ps_datawarehouse.renames import RenameTimeline, build_rename_timeline, list_name_spans
from tz_ps_models import NetworkAlias, NetworkKey, ProjectAlias, SavedStepOutput

from tz_ps_conductor.dependencies import get_warehouse, get_workflow_run_store
from tz_ps_workflow._project_workflows import ProjectWorkflows


def list_saved_versions(project: str, workflow_name: str) -> list[SavedStepOutput]:
    """For a caller with no store of its own, such as a notebook. It reads both from the
    composition root; ``list_saved_versions_in`` takes them as arguments."""
    return list_saved_versions_in(
        get_workflow_run_store(), get_warehouse(), project=project, workflow_name=workflow_name
    )


def list_saved_versions_in(
    store: WorkflowRunStore, warehouse: Warehouse, *, project: str, workflow_name: str
) -> list[SavedStepOutput]:
    """Each version that a run of the workflow saved, oldest first, with the network under
    the name it has now. A rename of the project keeps its runs' saves in the list, and a new
    project that takes the old name gets none of them. A rename of the workflow keeps the
    saves of a run of its stored versions. A save stays in the list after its run record is
    gone."""
    project_aliases = warehouse.projects.list_aliases()
    network_aliases = warehouse.networks.list_aliases()
    saves = store.list_saved_step_outputs(
        SavedStepOutputFilter(
            workflow_name=workflow_name,
            spans=_build_spans_of_the_project(project_aliases, network_aliases, project),
            workflow_names_by_version=ProjectWorkflows(
                project, warehouse.workflows
            ).read_names_by_version(),
        )
    )
    timeline = build_rename_timeline(project_aliases, network_aliases)
    return [_build_save_under_its_current_name(timeline, saved) for saved in saves]


def _build_spans_of_the_project(
    project_aliases: Sequence[ProjectAlias],
    network_aliases: Sequence[NetworkAlias],
    project: str,
) -> tuple[SavedProjectSpan, ...]:
    """The row holds the project the run named, so a rename since then has moved it. The
    window of each earlier name keeps out the saves of another project that held that name."""
    return tuple(
        SavedProjectSpan(
            project=span.project, saved_from=span.created_from, saved_before=span.created_before
        )
        for span in list_name_spans(project_aliases, network_aliases, project)
    )


def _build_save_under_its_current_name(
    timeline: RenameTimeline, saved: SavedStepOutput
) -> SavedStepOutput:
    key = NetworkKey(project=saved.network.project, name=saved.network.name)
    current = timeline.find_current_key(key, as_of=saved.saved_at)
    if current is None:
        return saved
    network = saved.network.model_copy(update={"project": current.project, "name": current.name})
    return saved.model_copy(update={"network": network})
