from __future__ import annotations

from tz_ps_workflow import list_steps


def test_the_supply_steps_are_announced_to_every_workflow() -> None:
    """A run uses only the steps a ``tz_ps_workflow.steps`` entry point announces, so a
    package that is installed but not announced runs nothing."""
    described = {step.name: step for step in list_steps()}

    assert set(described) >= {"supply.add_consumer", "supply.set_import_share"}
    assert described["supply.add_consumer"].group == "Supply"
    assert described["supply.add_consumer"].label == "Add the consumer"
