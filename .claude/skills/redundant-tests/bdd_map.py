import json
import os
from importlib.metadata import version
from pathlib import Path

import pytest

try:
    from pytest_bdd.scenario import scenario_wrapper_template_registry
except ImportError as error:
    raise ImportError(
        f"bdd_map cannot find the scenario registry of pytest-bdd 9 in pytest-bdd {version('pytest-bdd')}"
    ) from error

MAP_VARIABLE = "REDUNDANT_TESTS_BDD_MAP"
REPO_ROOT = Path(__file__).resolve().parents[3]


def pytest_collection_finish(session: pytest.Session) -> None:
    target = os.environ.get(MAP_VARIABLE)
    if not target:
        return
    scenarios = map_scenarios(session.items)
    if not scenarios:
        raise pytest.UsageError("bdd_map found no scenario in the collected tests")
    Path(target).write_text(json.dumps(scenarios, indent=2, sort_keys=True))


def map_scenarios(items: list[pytest.Item]) -> dict[str, dict]:
    scenarios = {}
    for item in items:
        template = find_template(item)
        if template is not None:
            scenarios[strip_parameters(item.nodeid)] = describe_scenario(template)
    return scenarios


def find_template(item: pytest.Item):
    if not isinstance(item, pytest.Function):
        return None
    return scenario_wrapper_template_registry.get(item.obj)


def strip_parameters(node_id: str) -> str:
    return node_id.partition("[")[0]


def describe_scenario(template) -> dict:
    feature = Path(template.feature.filename).resolve().relative_to(REPO_ROOT)
    return {"feature": feature.as_posix(), "scenario": template.name}
