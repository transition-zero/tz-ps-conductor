from __future__ import annotations

from tz_ps_workflow import list_steps


def test_the_cfe_steps_are_announced_to_every_workflow() -> None:
    """A run uses only the steps a ``tz_ps_workflow.steps`` entry point announces, so a
    package that is installed but not announced runs nothing."""
    described = {step.name: step for step in list_steps()}

    assert set(described) >= {"cfe.add_buyer", "cfe.set_grid_cfe_share"}
    assert described["cfe.add_buyer"].group == "CFE"
    assert described["cfe.add_buyer"].label == "Add the buyer"
