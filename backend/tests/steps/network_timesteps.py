from __future__ import annotations

from pytest_bdd import parsers, then

from tests.steps.api_lifecycle import LifecycleContext, _body


@then("the body names the version that was remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    assert _body(lifecycle_context)["version_id"] == lifecycle_context.version_id


@then(parsers.parse('the problem detail says "{text}"'))
def _(lifecycle_context: LifecycleContext, text: str) -> None:
    detail = _body(lifecycle_context)["detail"]
    assert text in detail, detail
