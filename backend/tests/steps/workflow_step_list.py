"""The steps here share ``framework_read_context`` with framework_description.py, whose
steps read an ETag, so the revalidation scenarios reuse its wording."""

from __future__ import annotations

import json
from typing import Any, Final

from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _body
from tests.steps.framework_description import FrameworkReadContext, _as_form, _first_etag, _send
from tests.steps.workflow_run_reads import _read_rows

STEPS_URL: Final = "/api/workflow-steps"


def _list_steps(context: LifecycleContext) -> dict[str, Any]:
    return {step["name"]: step for step in _body(context)["items"]}


def _get_step(context: LifecycleContext, name: str) -> dict[str, Any]:
    listed = _list_steps(context)
    assert name in listed, sorted(listed)
    found: dict[str, Any] = listed[name]
    return found


def _get_parameter(context: LifecycleContext, step: str, parameter: str) -> dict[str, Any]:
    found = _get_step(context, step)["parameters"]
    named: dict[str, dict[str, Any]] = {held["name"]: held for held in found}
    assert parameter in named, sorted(named)
    return named[parameter]


def _split(names: str) -> list[str]:
    return [name.strip() for name in names.split(",")]


@when("the workflow steps are listed")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    framework_read_context.first = _send(lifecycle_context, STEPS_URL)


@when(parsers.parse("the workflow steps are listed again with the {form} ETag they were served"))
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    form: str,
) -> None:
    _send(lifecycle_context, STEPS_URL, _as_form(_first_etag(framework_read_context), form))


@when(parsers.parse("the workflow steps are listed with the ETag '{etag}'"))
def _(lifecycle_context: LifecycleContext, etag: str) -> None:
    _send(lifecycle_context, STEPS_URL, etag)


@then(parsers.parse('the step list holds "{names}"'))
def _(lifecycle_context: LifecycleContext, names: str) -> None:
    listed = _list_steps(lifecycle_context)
    assert [name for name in _split(names) if name not in listed] == []


@then(parsers.parse('step "{name}" reads label "{label}", group "{group}" and package "{package}"'))
def _(lifecycle_context: LifecycleContext, name: str, label: str, group: str, package: str) -> None:
    found = _get_step(lifecycle_context, name)
    assert (found["label"], found["group"], found["package"]) == (label, group, package)


@then(parsers.parse('step "{name}" reads its package as "{package}"'))
def _(lifecycle_context: LifecycleContext, name: str, package: str) -> None:
    assert _get_step(lifecycle_context, name)["package"] == package


@then(parsers.parse('step "{name}" describes itself as "{description}"'))
def _(lifecycle_context: LifecycleContext, name: str, description: str) -> None:
    assert _get_step(lifecycle_context, name)["description"] == description


@then(parsers.parse('the parameters of step "{name}" read'))
def _(lifecycle_context: LifecycleContext, name: str, datatable: list[list[str]]) -> None:
    found = _get_step(lifecycle_context, name)["parameters"]
    assert [_build_parameter_row(held) for held in found] == _read_rows(datatable)


@then(parsers.parse('the parameter "{parameter}" of step "{name}" allows "{values}"'))
def _(lifecycle_context: LifecycleContext, parameter: str, name: str, values: str) -> None:
    found = _get_parameter(lifecycle_context, name, parameter)
    assert found["type"]["allowed_values"] == _split(values)


@then(parsers.parse('the parameter "{parameter}" of step "{name}" is a "{kind}"'))
def _(lifecycle_context: LifecycleContext, parameter: str, name: str, kind: str) -> None:
    assert _get_parameter(lifecycle_context, name, parameter)["type"]["kind"] == kind


@then(parsers.parse('the output of step "{name}" is a "{kind}"'))
def _(lifecycle_context: LifecycleContext, name: str, kind: str) -> None:
    assert _get_step(lifecycle_context, name)["output"]["kind"] == kind


@then(
    parsers.parse('the output of step "{name}" is a "{kind}" whose fields read "{fields}"'),
)
def _(lifecycle_context: LifecycleContext, name: str, kind: str, fields: str) -> None:
    output = _get_step(lifecycle_context, name)["output"]
    assert output["kind"] == kind
    assert [held["name"] for held in output["fields"]] == _split(fields)


@then("every built-in step can be edited")
def _(lifecycle_context: LifecycleContext) -> None:
    listed = _list_steps(lifecycle_context).values()
    built_in = [step for step in listed if step["name"].startswith("workflow.")]
    assert [step["name"] for step in built_in if not step["is_editable"]] == []


@then(parsers.parse('step "{name}" cannot be edited'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    assert _get_step(lifecycle_context, name)["is_editable"] is False


def _build_parameter_row(parameter: dict[str, Any]) -> dict[str, str]:
    return {
        "name": parameter["name"],
        "kind": parameter["type"]["kind"],
        "is_required": json.dumps(parameter["is_required"]),
        "is_keyword_only": json.dumps(parameter["is_keyword_only"]),
        "is_optional": json.dumps(parameter["type"]["is_optional"]),
        "default": _build_default_text(parameter),
    }


def _build_default_text(parameter: dict[str, Any]) -> str:
    """An empty cell is a parameter with no default, and `null` a default of None."""
    if "default" not in parameter:
        return ""
    return json.dumps(parameter["default"]).strip('"')
