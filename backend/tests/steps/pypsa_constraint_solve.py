from __future__ import annotations

import json

import pytest
from pytest_bdd import parsers, then

from tests.steps.api_lifecycle import LifecycleContext, _body


@then(parsers.re(r"the results report the constraints (?P<constraints>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, constraints: str) -> None:
    reported = _body(lifecycle_context)["constraints"]
    expected = json.loads(constraints)
    assert [(each["name"], each["binding"]) for each in reported] == [
        (each["name"], each["binding"]) for each in expected
    ], reported
    assert [each["dual"] for each in reported] == pytest.approx(
        [each["dual"] for each in expected], abs=1e-6
    ), reported


@then(parsers.parse('the run failed as "{reason}" naming "{named}"'))
def _(lifecycle_context: LifecycleContext, reason: str, named: str) -> None:
    run = _body(lifecycle_context)
    assert (run["status"], run["failure_reason"]) == ("failed", reason), run
    assert named in run["error"], run
