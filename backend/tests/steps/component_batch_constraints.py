from __future__ import annotations

import json
from typing import Any

import pytest
from pytest_bdd import given, parsers
from tz_ps_models import CustomConstraint

from tz_ps_conductor import Project


@given(
    parsers.re(
        r'the constraints of "(?P<project>[^"]+)"/"(?P<network>[^"]+)" become '
        r"(?P<constraints>\[.*\]) just before the next batch writes$"
    )
)
def _(monkeypatch: pytest.MonkeyPatch, project: str, network: str, constraints: str) -> None:
    """Another save lands between the batch's read of the network and its write."""
    theirs = [CustomConstraint.model_validate(held) for held in json.loads(constraints)]
    pending = [True]

    def land_theirs() -> None:
        if pending:
            pending.clear()
            Project.get(project).update_constraints(network, theirs, title="theirs")

    for method in ("update_components", "write_series"):
        original = getattr(Project, method)

        def write(self: Project, *args: Any, __original: Any = original, **kwargs: Any) -> Any:
            land_theirs()
            return __original(self, *args, **kwargs)

        monkeypatch.setattr(Project, method, write)
