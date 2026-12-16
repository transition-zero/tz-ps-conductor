from __future__ import annotations

import re
from collections.abc import Collection
from itertools import count
from typing import Final

from tz_ps_workflow._graph import WorkflowGraph, iterate_graph_steps
from tz_ps_workflow._module_names import list_names_of_parts
from tz_ps_workflow._names import build_output_name, build_pass_name, is_step_id

_FALLBACK_ID: Final = "step"


def build_free_step_id(graph: WorkflowGraph, name: str, also_taken: Collection[str] = ()) -> str:
    """An id for a new node called after ``name``: its last word in kebab case, with ``-2``,
    ``-3`` and so on when the graph holds it or the module takes a name of it. It is the id
    the workflow editor builds (``buildNodeId`` in ``form.ts``)."""
    word = re.sub(r"[^a-z0-9]+", "-", name.rsplit(".", 1)[-1].lower())
    word = re.sub(r"^[^a-z]+|-+$", "", word)
    word = re.sub(r"-\d+$", "", word)
    stem = word if is_step_id(word) else _FALLBACK_ID
    taken = {*also_taken, *(step.step_id for step in iterate_graph_steps(graph))}
    claimed = list_names_of_parts(graph)
    candidates = (stem if number == 1 else f"{stem}-{number}" for number in count(1))
    return next(
        candidate
        for candidate in candidates
        if candidate not in taken
        and build_output_name(candidate) not in claimed
        and build_pass_name(candidate) not in claimed
    )
