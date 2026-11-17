from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import (
    ComponentModel,
    Framework,
    NetworkModel,
    UnknownComponentTypeError,
    UnknownFrameworkError,
)
from tz_ps_solver_pypsa.statics import SolveMeasurements, build_solved_network
from tz_ps_solver_support import SolvedNetwork

_DISPATCH_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "zone_1"},
    {
        "component_type": "Generator",
        "name": "gas",
        "bus": "zone_1",
        "p_nom": 100.0,
        "marginal_cost": 50.0,
    },
    {"component_type": "Load", "name": "demand", "bus": "zone_1", "p_set": 30.0},
)


@dataclass
class VocabularyContext:
    framework: Framework | None = None
    network: NetworkModel | None = None
    solved: SolvedNetwork | None = None
    refusal: Exception | None = None


@pytest.fixture
def vocabulary_context() -> VocabularyContext:
    return VocabularyContext()


def _capture(context: VocabularyContext, call: Any) -> None:
    try:
        call()
    except Exception as exc:
        context.refusal = exc


@given("the registered PyPSA framework")
def _(vocabulary_context: VocabularyContext) -> None:
    vocabulary_context.framework = Framework.get(tz_ps_pypsa.FRAMEWORK_NAME)


@given("a single-snapshot dispatch network")
def _(vocabulary_context: VocabularyContext) -> None:
    network = NetworkModel(name="baseline", framework_name=tz_ps_pypsa.FRAMEWORK_NAME)
    for attributes in _DISPATCH_COMPONENTS:
        # Splatted rather than passed as keywords: ComponentModel carries its attributes
        # as extras, which a keyword call cannot express to the type checker.
        network.add_or_replace(ComponentModel(**attributes))
    vocabulary_context.network = network


@when(parsers.parse('component type "{name}" is required of it'))
def _(vocabulary_context: VocabularyContext, name: str) -> None:
    framework = vocabulary_context.framework
    assert framework is not None
    _capture(vocabulary_context, lambda: framework.get_component_type(name))


@when(parsers.parse('framework "{name}" is fetched'))
def _(vocabulary_context: VocabularyContext, name: str) -> None:
    _capture(vocabulary_context, lambda: Framework.get(name))


@when("it is solved through PyPSA")
def _(vocabulary_context: VocabularyContext) -> None:
    network = vocabulary_context.network
    assert network is not None
    pypsa_network = build_pypsa_network(network)
    pypsa_network.optimize(include_objective_constant=False)
    outcome = SolveMeasurements(objective=float(pypsa_network.objective or 0.0), seconds=0.0)
    vocabulary_context.solved = build_solved_network(network, pypsa_network, outcome)


@then("the refusal is an unknown component type")
def _(vocabulary_context: VocabularyContext) -> None:
    assert isinstance(vocabulary_context.refusal, UnknownComponentTypeError)


@then("the refusal is an unknown framework")
def _(vocabulary_context: VocabularyContext) -> None:
    assert isinstance(vocabulary_context.refusal, UnknownFrameworkError)


@then("the refusal is a ValueError")
def _(vocabulary_context: VocabularyContext) -> None:
    assert isinstance(vocabulary_context.refusal, ValueError)


@then(parsers.parse('the framework declares "{type_name}" with the list name "{list_name}"'))
def _(vocabulary_context: VocabularyContext, type_name: str, list_name: str) -> None:
    framework = vocabulary_context.framework
    assert framework is not None
    assert framework.get_component_type(type_name).url_token == list_name


@then(parsers.parse('the solved network is indexed by the snapshot "{snapshot}"'))
def _(vocabulary_context: VocabularyContext, snapshot: str) -> None:
    assert vocabulary_context.solved is not None
    assert vocabulary_context.solved.document["timesteps"] == [snapshot]
