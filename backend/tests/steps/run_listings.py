from __future__ import annotations

from pytest_bdd import parsers, then

from tests.steps.api_lifecycle import LifecycleContext, _body


@then(
    parsers.parse(
        "the run listing reports {total:d} runs in total, at limit {limit:d} and offset {offset:d}"
    )
)
def _(lifecycle_context: LifecycleContext, total: int, limit: int, offset: int) -> None:
    body = _body(lifecycle_context)
    assert (body["total"], body["limit"], body["offset"]) == (total, limit, offset), body
