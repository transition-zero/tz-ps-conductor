from __future__ import annotations

from tz_ps_datawarehouse import SavedStepOutputFilter, Warehouse
from tz_ps_datawarehouse.renames import find_current_key
from tz_ps_models import NetworkKey, SavedStepOutput

from tz_ps_conductor.dependencies import get_warehouse, get_workflow_run_store


def list_saved_versions(project: str, workflow_name: str) -> list[SavedStepOutput]:
    """Each version that a run of the workflow saved, oldest first, with the network under
    the name it has now. A save stays in the list after its run record is gone."""
    store = get_workflow_run_store()
    saves = store.list_saved_step_outputs(
        SavedStepOutputFilter(project=project, workflow_name=workflow_name)
    )
    if not saves:
        return []
    return _build_saves_under_their_current_names(get_warehouse(), saves)


def _build_saves_under_their_current_names(
    warehouse: Warehouse, saves: list[SavedStepOutput]
) -> list[SavedStepOutput]:
    """The row holds the name the save wrote, so a rename since then has moved it. The two
    alias lists are read once, because each read is the whole history of renames."""
    project_aliases = warehouse.projects.list_aliases()
    network_aliases = warehouse.networks.list_aliases()
    moved = []
    for saved in saves:
        key = NetworkKey(project=saved.network.project, name=saved.network.name)
        current = find_current_key(project_aliases, network_aliases, key, as_of=saved.saved_at)
        moved.append(
            saved if current is None else _build_save_under_its_current_name(saved, current)
        )
    return moved


def _build_save_under_its_current_name(saved: SavedStepOutput, key: NetworkKey) -> SavedStepOutput:
    network = saved.network.model_copy(update={"project": key.project, "name": key.name})
    return saved.model_copy(update={"network": network})
