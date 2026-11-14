from __future__ import annotations

import keyword
import re
from typing import Final

from tz_ps_workflow.errors import MalformedNameError, ReservedNameError

LOOP_INPUT_NAME: Final = "loop_input"

# The keywords of Workflow.run and of StoredWorkflow.run, so a variable of one of these
# names could not be given. A keyword added to either call belongs here too.
_RUN_KEYWORDS: Final = frozenset({"project", "solve_params", "idempotency_key"})

# The names the editor's own routes take under /projects/{project}/workflows/, so a
# workflow of one of these names is one the editor can never open. A route added there
# belongs here too.
_EDITOR_ROUTE_NAMES: Final = frozenset({"new"})

_OUTPUT_SUFFIX: Final = "_output"
_HYPHENATED: Final = re.compile(r"[a-z][a-z0-9]*(-[a-z0-9]+)*")
_UNDERSCORED: Final = re.compile(r"[a-z][a-z0-9]*(_[a-z0-9]+)*")


def validate_workflow_name(name: str) -> str:
    _validate_pattern("workflow name", name, _HYPHENATED, "raise-gas")
    _validate_not_keyword("workflow name", name, build_python_name(name))
    if name in _EDITOR_ROUTE_NAMES:
        raise ReservedNameError(
            f"the workflow name {name!r} is kept for the editor's own route; choose another name"
        )
    return name


def validate_step_id(step_id: str) -> str:
    return _validate_pattern("step id", step_id, _HYPHENATED, "raise-gas")


def validate_variable_name(name: str) -> str:
    _validate_pattern("variable name", name, _UNDERSCORED, "step_mw")
    _validate_not_keyword("variable name", name, name)
    if name in _RUN_KEYWORDS:
        raise ReservedNameError(f"the variable name {name!r} is a keyword of Workflow.run")
    return name


def validate_keyword_name(step_id: str, name: str) -> None:
    if name == "id":
        raise ReservedNameError(f"step {step_id!r} takes the keyword 'id', which its call passes")
    if not name.isidentifier() or keyword.iskeyword(name):
        raise MalformedNameError(f"step {step_id!r} takes the keyword {name!r}, not a Python name")


def build_python_name(name: str) -> str:
    return name.replace("-", "_")


def parse_python_name(python_name: str) -> str:
    """Exact, because no workflow name or step id holds an underscore."""
    return python_name.replace("_", "-")


def build_output_name(step_id: str) -> str:
    return f"{build_python_name(step_id)}{_OUTPUT_SUFFIX}"


def find_output_step_id(name: str) -> str | None:
    """The step whose output ``build_output_name`` gives this name."""
    if not name.endswith(_OUTPUT_SUFFIX) or name == _OUTPUT_SUFFIX:
        return None
    return parse_python_name(name.removesuffix(_OUTPUT_SUFFIX))


def _validate_pattern(kind: str, name: str, pattern: re.Pattern[str], example: str) -> str:
    if pattern.fullmatch(name) is None:
        raise MalformedNameError(
            f"the {kind} {name!r} must match {pattern.pattern}, for example {example!r}"
        )
    return name


def _validate_not_keyword(kind: str, name: str, python_name: str) -> None:
    if keyword.iskeyword(python_name):
        raise ReservedNameError(f"the {kind} {name!r} becomes the Python keyword {python_name!r}")


def build_pass_name(loop_id: str) -> str:
    return f"{build_python_name(loop_id)}_pass"
