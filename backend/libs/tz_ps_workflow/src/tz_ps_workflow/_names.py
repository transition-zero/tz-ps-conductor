from __future__ import annotations

import keyword
import re
import unicodedata
from typing import Final

from tz_ps_workflow.errors import MalformedNameError, ReservedNameError

LOOP_INPUT_NAME: Final = "loop_input"

LOOP_ITEM_NAME: Final = "loop_item"

CURRENT_PASS_NAME: Final = "current_pass"

# The method and the field of LoopPass that a loop test reads.
PREVIOUS_METHOD_NAME: Final = "previous"
PASS_NUMBER_NAME: Final = "number"

ABS_NAME: Final = "abs"

_PREVIOUS_PREFIX: Final = "previous_"

# The parameters of Workflow.run and of StoredWorkflow.run, so a variable of one of these
# names could not be given. A parameter added to either call belongs here too.
_RUN_KEYWORDS: Final = frozenset({"project", "solve_params", "idempotency_key", "up_to"})

# The names the editor's own routes take under /projects/{project}/workflows/, so a
# workflow of one of these names is one the editor can never open. A route added there
# belongs here too.
_EDITOR_ROUTE_NAMES: Final = frozenset({"new"})

_OUTPUT_SUFFIX: Final = "_output"
_PASS_SUFFIX: Final = "_pass"
_HYPHENATED: Final = re.compile(r"[a-z][a-z0-9]*(-[a-z0-9]+)*")
_UNDERSCORED: Final = re.compile(r"[a-z][a-z0-9]*(_[a-z0-9]+)*")


def validate_workflow_name(name: str) -> str:
    _validate_pattern("workflow name", name, _HYPHENATED, "raise-gas")
    _validate_not_keyword("workflow name", name, build_python_name(name))
    return name


def validate_stored_workflow_name(name: str) -> str:
    """A name a workflow is stored under. The editor's route names are refused here and
    not in ``validate_workflow_name``, which every parse of stored code runs: code written
    under one of those names still reads back and still runs."""
    validate_workflow_name(name)
    if name in _EDITOR_ROUTE_NAMES:
        raise ReservedNameError(
            f"the workflow name {name!r} is kept for the editor's own route; choose another name"
        )
    return name


def validate_step_id(step_id: str) -> str:
    return _validate_pattern("step id", step_id, _HYPHENATED, "raise-gas")


def is_step_id(text: str) -> bool:
    return _HYPHENATED.fullmatch(text) is not None


def validate_variable_name(name: str) -> str:
    _validate_pattern("variable name", name, _UNDERSCORED, "step_mw")
    _validate_not_keyword("variable name", name, name)
    if name in _RUN_KEYWORDS:
        raise ReservedNameError(f"the variable name {name!r} is a parameter of Workflow.run")
    return name


def validate_keyword_name(step_id: str, name: str) -> None:
    if name == "id":
        raise ReservedNameError(f"step {step_id!r} takes the keyword 'id', which its call passes")
    if not name.isidentifier() or keyword.iskeyword(name):
        raise MalformedNameError(f"step {step_id!r} takes the keyword {name!r}, not a Python name")
    if name == "__debug__":
        raise ReservedNameError(
            f"step {step_id!r} takes the keyword {name!r}, which Python cannot assign"
        )
    read = unicodedata.normalize("NFKC", name)
    if read != name:
        raise MalformedNameError(
            f"step {step_id!r} takes the keyword {name!r}, which Python reads as {read!r}"
        )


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


def build_previous_name(step_id: str, attributes: tuple[str, ...]) -> str:
    """The name of what a step, or a field of its output, gave in the pass before, as
    ``previous_wind_mw``."""
    return "_".join((f"{_PREVIOUS_PREFIX}{build_python_name(step_id)}", *attributes))


def build_pass_name(loop_id: str) -> str:
    return f"{build_python_name(loop_id)}{_PASS_SUFFIX}"


def parse_pass_name(pass_name: str) -> str:
    """The id of the loop whose pass function ``build_pass_name`` names."""
    return parse_python_name(pass_name.removesuffix(_PASS_SUFFIX))
