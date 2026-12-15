from __future__ import annotations

from collections.abc import Iterable
from typing import Final

from tz_ps_workflow._graph import Step, iterate_steps
from tz_ps_workflow._step_objects import OUTPUT_FOLDER, RECORDED_FOLDER
from tz_ps_workflow.errors import ReservedNameError, locate_refusal

# A step inside a call or a pass lives under <key>/<step id>/, beside the folders that the call
# or the pass keeps its own objects in, so a step that took one of their names would sit inside
# those objects.
_OWN_FOLDERS: Final = frozenset({RECORDED_FOLDER, OUTPUT_FOLDER})


def validate_step_ids_beside_folders(steps: Iterable[Step], container: str, keeper: str) -> None:
    for held in iterate_steps(steps):
        if held.step_id in _OWN_FOLDERS:
            with locate_refusal(held.step_id):
                raise ReservedNameError(
                    f"a step of {container} may not take the id {held.step_id!r}, which "
                    f"{keeper} keeps its own objects under"
                )
