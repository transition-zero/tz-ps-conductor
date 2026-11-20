from __future__ import annotations

from dataclasses import dataclass, field

import pytest
from pytest_bdd import when

from tz_ps_conductor.network import Network


class _RecordingRunner:
    def __init__(self) -> None:
        self.submitted: list[object] = []

    def solve(self, *args: object, **kwargs: object) -> str:
        self.submitted.append((args, kwargs))
        return "run"


@dataclass
class ValidationContext:
    network: Network | None = None
    runner: _RecordingRunner = field(default_factory=_RecordingRunner)
    error: Exception | None = None


@pytest.fixture
def validation_context() -> ValidationContext:
    return ValidationContext()


def _network_of(context: ValidationContext) -> Network:
    assert context.network is not None
    return context.network


@when("validate() runs")
def validation_when_validated(validation_context: ValidationContext) -> None:
    network = _network_of(validation_context)
    try:
        network.validate()
    except Exception as error:  # noqa: BLE001 - the refusal is what a scenario asserts
        validation_context.error = error
