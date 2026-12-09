from __future__ import annotations

import pytest
from pytest_bdd import given, parsers, then
from tz_ps_models import Framework, MethodWrites, RunMethod

from tests.steps.api_lifecycle import LifecycleContext, _body


@given(
    parsers.parse('framework "{framework}" also declares method "{method}", which writes inputs')
)
def _(monkeypatch: pytest.MonkeyPatch, framework: str, method: str) -> None:
    installed = Framework.get(framework)
    declared = installed.methods
    writing_inputs = RunMethod(
        name=method,
        label=method.title(),
        description="Changes the inputs of the version it runs on.",
        writes=MethodWrites.INPUTS,
        has_objective=False,
        options=declared[0].options,
    )
    monkeypatch.setattr(
        type(installed), "methods", property(lambda _self: (*declared, writing_inputs))
    )


@then("the problem detail says the run's method wrote no results")
def _(lifecycle_context: LifecycleContext) -> None:
    detail = _body(lifecycle_context)["detail"]
    expected = (
        f"run '{lifecycle_context.run_id}' ran method 'fix', which changes inputs and writes "
        "no results"
    )
    assert detail == expected, detail
