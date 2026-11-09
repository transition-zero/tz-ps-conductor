from __future__ import annotations

from typing import Any

from pytest_bdd import parsers, then

from tests.steps.api_lifecycle import LifecycleContext, _body
from tests.steps.framework_description import FrameworkReadContext, _first_etag


def _outputs(context: LifecycleContext) -> dict[str, Any]:
    outputs: dict[str, Any] = _body(context)["outputs"]
    return outputs


@then("the component listing holds no outputs member")
def _(lifecycle_context: LifecycleContext) -> None:
    assert "outputs" not in _body(lifecycle_context)


@then(parsers.parse('the listing\'s outputs have the status "{status}"'))
def _(lifecycle_context: LifecycleContext, status: str) -> None:
    assert _outputs(lifecycle_context)["status"] == status


@then(parsers.parse('the listing\'s outputs give generator "{name}" a {attribute} of {value:f}'))
def _(lifecycle_context: LifecycleContext, name: str, attribute: str, value: float) -> None:
    assert _outputs(lifecycle_context)["values"][name][attribute] == value


@then(parsers.parse('the listing\'s outputs give generator "{name}" no {attribute} value'))
def _(lifecycle_context: LifecycleContext, name: str, attribute: str) -> None:
    assert attribute not in _outputs(lifecycle_context)["values"].get(name, {})


@then(
    parsers.parse(
        'the listing\'s outputs give generator "{name}" an output series {attribute} of '
        "{length:d} values"
    )
)
def _(lifecycle_context: LifecycleContext, name: str, attribute: str, length: int) -> None:
    assert _outputs(lifecycle_context)["series"][name][attribute] == length


@then("the listing's outputs hold no series length")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _outputs(lifecycle_context)["series"] == {}


@then("the listing's outputs hold no value and no series length")
def _(lifecycle_context: LifecycleContext) -> None:
    outputs = _outputs(lifecycle_context)
    assert (outputs["values"], outputs["series"]) == ({}, {})


@then(parsers.parse("no generator in the listing holds a {attribute}"))
def _(lifecycle_context: LifecycleContext, attribute: str) -> None:
    items = _body(lifecycle_context)["items"]
    assert items, "the listing holds no component, so this test proves nothing"
    assert all(attribute not in item for item in items)


@then("the listing's ETag differs from the remembered ETag")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.headers["ETag"] != _first_etag(framework_read_context)


@then("the listing's ETag is not the bare version id")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    version_id = _body(lifecycle_context)["version_id"]
    assert lifecycle_context.response.headers["ETag"] != f'"{version_id}"'
