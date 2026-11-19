from __future__ import annotations

from pytest_bdd import parsers, then

from tests.steps.api_lifecycle import LifecycleContext, _body


@then(parsers.parse('the problem names method "{method}" and reason "{reason}"'))
def _(lifecycle_context: LifecycleContext, method: str, reason: str) -> None:
    body = _body(lifecycle_context)
    assert (body.get("method"), body.get("reason")) == (method, reason), body
