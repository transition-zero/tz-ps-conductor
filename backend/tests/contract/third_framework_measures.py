from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from contextlib import ExitStack
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

import pandas as pd
import pytest
import tz_ps_models.framework as framework_registry
import tz_ps_pypsa
import yaml
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from tz_ps_datawarehouse import (
    RunValuesNotKeptError,
    StorageConfig,
    build_solved_network_writer,
)
from tz_ps_http.routes import get_runner_dependency
from tz_ps_models import (
    RUN_VALUES_COLUMNS,
    BuiltIn,
    ComponentType,
    LogLine,
    Measure,
    MethodPrecondition,
    NetworkKey,
    NetworkModel,
    RunInput,
    RunMethod,
    RunTarget,
    RunValueKind,
    RunWarning,
)
from tz_ps_models.expressions import AttributeFacts, AttributeKind, ExpressionProblem, Reference
from tz_ps_models.values import MetadataValue
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest, SolveTask
from tz_ps_runner import HandoverSpace, LocalSolveWorker, Runner, SolverRegistry
from tz_ps_solver_support import write_run_values
from tz_ps_testing.paths import REPOSITORY
from tz_ps_testing.solved_handover import write_solved_handover
from tz_ps_testing.stub_framework import StubFramework

from tests.steps.api_client import (
    add_components,
    build_client_on,
    create_network,
    create_project,
    get,
    network_url,
    poll_until_terminal,
    post,
    put,
)
from tz_ps_conductor.dependencies import (
    build_object_store,
    get_config,
    get_persistence,
    get_warehouse,
)

_CONTRACT = yaml.safe_load(
    (REPOSITORY / "contracts" / "openapi" / "core-api.yaml").read_text(encoding="utf-8")
)
_STAND_IN = "stand-in"
_TIMESTEPS = ("t0", "t1")
_IS_SUNNY = MethodPrecondition(name="is_sunny", unmet_detail="Wait for the sun.")
_SUNSHINE = Measure(
    name="sunshine_hours",
    description="The hours of sunshine each generator saw over the horizon.",
    unit="h",
    is_over_time=False,
    component_types=frozenset({"Generator"}),
)
_WITHDRAWAL = Measure(
    name="withdrawal",
    description="The energy each component took out of the system over the horizon.",
    unit="GWh",
    is_over_time=False,
)

_SUM = Measure(
    name="sum",
    description="A measure that shares its name with a function of the language.",
    unit="h",
    is_over_time=False,
)
_TOTAL_TIMESTEP_WEIGHT = Measure(
    name="total_timestep_weight",
    description="A measure that shares its name with a function of the language.",
    unit="h",
    is_over_time=False,
)
_SUNSHINE_DAYS = BuiltIn(
    name="sunshine_days",
    description="The days of sunshine each generator saw over the horizon.",
    unit="d",
    formula="sunshine_hours({components}) / 24",
    component_types=frozenset({"Generator"}),
)
_DOUBLE_AVAILABILITY = BuiltIn(
    name="double_availability",
    description="Twice each generator's availability, which reads an attribute.",
    unit="p.u.",
    formula="2 * {components}.p_max_pu",
    component_types=frozenset({"Generator"}),
)
_SUPPLY = Measure(
    name="supply",
    description="The energy each component put into the system in each timestep.",
    unit="GWh",
    is_over_time=True,
)
_OPTIMAL_CAPACITY = Measure(
    name="optimal_capacity",
    description="The capacity the solve chose for each component.",
    unit="GW",
    is_over_time=False,
)

_TOLL = Measure(
    name="toll",
    description="What each generator paid in each timestep.",
    unit="credits",
    is_over_time=True,
    is_money=True,
)

Row = tuple[str, str, str, int | None, float]
"""A measure's name, the component's type and name, the timestep or None, and the value."""


class _StandInLookup:
    def __init__(self, network: NetworkModel | None) -> None:
        self._network = network

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return None

    def has_network(self) -> bool:
        return self._network is not None

    def list_matches(self, reference: Reference) -> list[str]:
        if self._network is None:
            return []
        return sorted(
            component.name
            for component in self._network.components
            if component.component_type == reference.component_type
        )

    def list_reference_problems(self, reference: Reference) -> list[ExpressionProblem]:
        return []

    def list_matched_reference_problems(self, reference: Reference) -> list[ExpressionProblem]:
        return []

    def read_value(self, component_type: str, name: str, attribute: str) -> object:
        return None


class _StandInFramework(StubFramework):
    """A third framework no package ships, which declares a measure of its own and a
    ``withdrawal`` that does not vary over time, unlike PyPSA's."""

    def __init__(self) -> None:
        super().__init__(_STAND_IN)

    @property
    def measures(self) -> tuple[Measure, ...]:
        return (_SUNSHINE, _WITHDRAWAL)

    @property
    def money_unit(self) -> str:
        return "credits"

    @property
    def methods(self) -> tuple[RunMethod, ...]:
        shine = RunMethod(name="shine", label="Shine", description="", preconditions=(_IS_SUNNY,))
        return (*super().methods, shine)

    def list_run_warnings(self, metadata: Mapping[str, MetadataValue]) -> tuple[RunWarning, ...]:
        return (RunWarning(type="cloud-cover", detail=f"{metadata['cloudy']} were cloudy."),)

    def find_value_lookup(self, network: NetworkModel | None) -> _StandInLookup:
        return _StandInLookup(network)


class _InheritingLookup(_StandInLookup):
    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return AttributeFacts(AttributeKind.INPUT, False) if attribute == "zone" else None

    def read_value(self, component_type: str, name: str, attribute: str) -> object:
        return "north"


class _InheritingFramework(_StandInFramework):
    def __init__(self, inheriting: str) -> None:
        super().__init__()
        self._inheriting = inheriting

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return tuple(
            declared.model_copy(
                update={"has_resolved_attributes": declared.name == self._inheriting}
            )
            for declared in super().component_types
        )

    def find_value_lookup(self, network: NetworkModel | None) -> _InheritingLookup:
        return _InheritingLookup(network)


class _WritingSolver:
    """Writes the measure rows it is given, as a solver of ``framework`` would."""

    def __init__(self, framework: str, rows: Sequence[Row]) -> None:
        self.framework = framework
        self._rows = rows

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        request.log.write([LogLine(at=datetime.now(UTC), source="sunlib", text="solved")])
        handover = write_solved_handover(
            request.output_handover, timesteps=_TIMESTEPS, metadata={"cloudy": "t0 and t1"}
        )
        frame = pd.DataFrame(
            [
                (RunValueKind.MEASURE.value, name, kind, component, None, step, value)
                for name, kind, component, step, value in self._rows
            ],
            columns=list(RUN_VALUES_COLUMNS),
        )
        write_run_values(handover, frame, sorted({row[0] for row in self._rows}), None)
        return handover


class _InlineExecutor:
    def __init__(self) -> None:
        self._worker: LocalSolveWorker | None = None

    def bind(self, worker: LocalSolveWorker) -> None:
        self._worker = worker

    def cancel_solve(self, job_id: str) -> None:
        return None

    def discard_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        assert self._worker is not None, "no worker bound"
        attempt = self._worker.solve(SolveTask(job_id, input, target, params, 1))
        self._worker.record_outcome(job_id, self._worker.publish(job_id, attempt))


def _build_runner() -> Runner:
    store = build_object_store(get_config(StorageConfig))
    solvers = SolverRegistry(SolverDependencies(store))
    solvers.add_solver(
        _WritingSolver(
            _STAND_IN,
            [
                ("sunshine_hours", "Generator", "g1", None, 7.5),
                ("withdrawal", "Generator", "g1", None, 4.0),
                ("toll", "Generator", "g1", 0, 6.0),
                ("toll", "Generator", "g1", 1, 2.0),
                ("toll", "Generator", "g1", None, 8.0),
            ],
        )
    )
    solvers.add_solver(
        _WritingSolver(
            tz_ps_pypsa.FRAMEWORK_NAME,
            [
                ("withdrawal", "Generator", "g1", 0, 1.0),
                ("withdrawal", "Generator", "g1", 1, 2.0),
                ("withdrawal", "Generator", "g1", None, 3.0),
            ],
        )
    )
    executor = _InlineExecutor()
    runner = Runner(
        run_store=get_persistence().run_store,
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        solvers=solvers,
        executor=executor,
        handover=HandoverSpace(store, build_solved_network_writer(get_config(StorageConfig))),
    )
    executor.bind(runner.worker)
    return runner


@pytest.fixture
def client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    framework = _StandInFramework()
    monkeypatch.setitem(framework_registry._frameworks, framework.normalised_name, framework)
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, default_storage)
        runner = _build_runner()
        client.app.dependency_overrides[get_runner_dependency] = lambda: runner  # type: ignore[attr-defined]
        _expect_ok(create_project(client))
        yield client


def _expect_ok(response: Any) -> Any:
    assert response.is_success, f"{response.request.url} answered {response.text}"
    return response


def _validate(schema: str, body: Any) -> None:
    rooted = {"$ref": f"#/components/schemas/{schema}", "components": _CONTRACT["components"]}
    Draft202012Validator(rooted).validate(body)


def _solve(
    client: TestClient, network: str, framework: str, components: tuple[dict[str, Any], ...]
) -> str:
    _expect_ok(create_network(client, network=network, framework=framework, timesteps=_TIMESTEPS))
    for response in add_components(client, components, network=network):
        _expect_ok(response)
    run_id: str = _expect_ok(post(client, f"{network_url(network=network)}/runs", {})).json()["id"]
    assert poll_until_terminal(client, run_id).json()["status"] == "succeeded"
    return run_id


@pytest.fixture
def stand_in_run(client: TestClient) -> str:
    return _solve(
        client, "stand-in-net", _STAND_IN, ({"component_type": "Generator", "name": "g1"},)
    )


@pytest.fixture
def pypsa_run(client: TestClient) -> str:
    components = (
        {"component_type": "Bus", "name": "b1"},
        {"component_type": "Generator", "name": "g1", "bus": "b1"},
    )
    return _solve(client, "pypsa-net", tz_ps_pypsa.FRAMEWORK_NAME, components)


def _check(client: TestClient, expression: str) -> list[str]:
    body = {"derived_values": [{"name": "x", "expression": expression}]}
    url = f"{network_url(network='stand-in-net')}/derived-values:check"
    (checked,) = _expect_ok(post(client, url, body)).json()["derived_values"]
    return [problem["message"] for problem in checked["problems"]]


def _find(listed: Sequence[Mapping[str, Any]], name: str) -> Mapping[str, Any]:
    return next(held for held in listed if held["name"] == name)


def test_a_third_framework_serves_its_own_measure_with_its_unit(client: TestClient) -> None:
    # Act
    body = _expect_ok(get(client, f"/api/frameworks/{_STAND_IN}/measures")).json()

    # Assert
    assert [(held["name"], held["unit"]) for held in body["measures"]] == [
        ("sunshine_hours", "h"),
        ("withdrawal", "GWh"),
    ]
    assert _find(body["built_ins"], "objective")["unit"] == "credits"


def test_a_derived_value_on_a_third_framework_may_call_its_own_measure(
    client: TestClient, stand_in_run: str
) -> None:
    # Act
    problems = _check(client, "2 * sunshine_hours(Generator)")

    # Assert
    assert problems == []


def test_a_derived_value_on_a_third_framework_refuses_a_measure_only_pypsa_declares(
    client: TestClient, stand_in_run: str
) -> None:
    # Act
    problems = _check(client, "revenue(Generator)")

    # Assert
    assert problems == [f"`revenue` is not a function or a measure of a {_STAND_IN} network."]


def test_a_derived_value_on_a_third_framework_calculates_its_own_measure(
    client: TestClient, stand_in_run: str
) -> None:
    # Arrange
    body = {"derived_values": [{"name": "x", "expression": "2 * sunshine_hours(Generator)"}]}

    # Act
    answer = _expect_ok(
        post(client, f"/api/runs/{stand_in_run}/derived-values:calculate", body)
    ).json()

    # Assert
    (result,) = answer["derived_values"]
    assert result["problem"] is None, result
    assert [row["total"] for row in result["value"]["rows"]] == [15.0]


def test_a_third_framework_run_answers_its_own_measure_in_its_unit(
    client: TestClient, stand_in_run: str
) -> None:
    # Act
    body = _expect_ok(
        post(client, f"/api/runs/{stand_in_run}/measures:query", {"measures": ["sunshine_hours"]})
    ).json()

    # Assert
    (measure,) = body["measures"]
    assert (measure["unit"], [row["total"] for row in measure["rows"]]) == ("h", [7.5])


def test_a_third_framework_network_answers_a_values_query_of_its_own_measure(
    client: TestClient, stand_in_run: str
) -> None:
    # Arrange
    body = {"expression": "sunshine_hours(Generator)", "group_by": ["component"]}

    # Act
    answer = _expect_ok(
        post(client, f"{network_url(network='stand-in-net')}/values:query", body)
    ).json()

    # Assert
    assert (answer["unit"], [held["values"] for held in answer["series"]]) == ("h", [[7.5]])


def _group_by_zone(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, inheriting: str, expression: str
) -> list[str | None]:
    """The zones a network of one Bus and one Generator is grouped under."""
    components = (
        {"component_type": "Bus", "name": "b1"},
        {"component_type": "Generator", "name": "g1"},
    )
    _solve(client, "stand-in-net", _STAND_IN, components)
    monkeypatch.setitem(framework_registry._frameworks, _STAND_IN, _InheritingFramework(inheriting))
    body = {"expression": expression, "group_by": ["zone"]}
    answer = _expect_ok(post(client, f"{network_url(network='stand-in-net')}/values:query", body))
    zones: list[str | None] = answer.json()["keys"][0]["values"]
    return zones


@pytest.mark.parametrize("expression", ["withdrawal(Generator)", "withdrawal()"])
def test_a_third_framework_groups_a_measure_by_an_attribute_its_components_inherit(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, expression: str
) -> None:
    # Act
    zones = _group_by_zone(client, monkeypatch, "Generator", expression)

    # Assert
    assert zones == ["north"]


def test_a_type_stored_in_another_casing_still_inherits(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    declared = _InheritingFramework("Generator").component_types
    respelled = tuple(
        held.model_copy(update={"name": held.name.upper()}) if held.name == "Generator" else held
        for held in declared
    )
    monkeypatch.setattr(_InheritingFramework, "component_types", respelled)

    # Act
    zones = _group_by_zone(client, monkeypatch, "Generator", "withdrawal()")

    # Assert
    assert zones == ["north"]


def test_a_measure_of_a_type_that_does_not_inherit_groups_as_the_framework_answers(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every group key is read through the framework, so which type declares resolved
    attributes does not change the answer."""
    # Act
    zones = _group_by_zone(client, monkeypatch, "Bus", "withdrawal(Generator)")

    # Assert
    assert zones == ["north"]


def test_a_third_framework_run_reports_a_warning_and_a_log_source_of_its_own(
    client: TestClient, stand_in_run: str
) -> None:
    # Act
    run = _expect_ok(get(client, f"/api/runs/{stand_in_run}")).json()
    log = _expect_ok(get(client, f"/api/runs/{stand_in_run}/log")).json()

    # Assert
    assert run["warnings"] == [{"type": "cloud-cover", "detail": "t0 and t1 were cloudy."}]
    assert [(line["source"], line["text"]) for line in log["lines"]] == [("sunlib", "solved")]
    _validate("Run", run)
    _validate("RunLogPage", log)


def test_a_third_framework_method_names_a_precondition_of_its_own(
    client: TestClient, stand_in_run: str
) -> None:
    # Act
    body = _expect_ok(get(client, f"{network_url(network='stand-in-net')}/methods")).json()

    # Assert
    shine = _find(body["items"], "shine")
    assert (shine["reason"], shine["detail"]) == ("is_sunny", "Wait for the sun.")
    _validate("NetworkMethodPage", body)
    declared = _expect_ok(get(client, f"/api/frameworks/{_STAND_IN}/methods")).json()
    assert _find(declared["items"], "shine")["preconditions"] == ["is_sunny"]
    _validate("RunMethodPage", declared)


def test_a_third_framework_run_refuses_a_measure_only_pypsa_declares(
    client: TestClient, stand_in_run: str
) -> None:
    # Act
    response = post(client, f"/api/runs/{stand_in_run}/measures:query", {"measures": ["revenue"]})

    # Assert
    assert response.status_code == 422, response.text
    assert response.json()["type"] == "/problems/validation-failed"


def test_a_comparison_lists_a_third_frameworks_own_measure_as_absent_from_a_pypsa_run(
    client: TestClient, pypsa_run: str, stand_in_run: str
) -> None:
    # Act
    body = _expect_ok(post(client, "/api/runs:compare", {"runs": [pypsa_run, stand_in_run]}))

    # Assert
    compared = _find(body.json()["measures"], "sunshine_hours")
    assert (compared["absent_from"], compared["units"]) == ([pypsa_run], ["h", "h"])


def test_a_comparison_gives_only_totals_of_a_measure_whose_dimensions_differ(
    client: TestClient, pypsa_run: str, stand_in_run: str
) -> None:
    # Arrange
    query = {"runs": [pypsa_run, stand_in_run], "over_time": True}

    # Act
    body = _expect_ok(post(client, "/api/runs:compare", query))

    # Assert
    compared = _find(body.json()["measures"], "withdrawal")
    assert compared["absent_from"] == []
    assert compared["units"] == ["MWh", "GWh"]
    assert [row["cells"] for row in compared["rows"]] == [
        [{"total": 3.0, "values": None}, {"total": 4.0, "values": None}]
    ]


def _keep_no_run_values(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(runner: Runner, *args: object, **kwargs: object) -> None:
        raise RunValuesNotKeptError(NetworkKey(project="acme", name="stand-in-net"))

    monkeypatch.setattr(Runner, "read_run_values", refuse)


def test_a_measure_its_framework_does_not_declare_is_refused_before_any_value_is_read(
    client: TestClient, stand_in_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _keep_no_run_values(monkeypatch)

    # Act
    response = post(client, f"/api/runs/{stand_in_run}/measures:query", {"measures": ["revenue"]})

    # Assert
    assert response.status_code == 422, response.text


def test_a_comparison_refuses_a_measure_no_compared_run_declares_before_any_value_is_read(
    client: TestClient, pypsa_run: str, stand_in_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _keep_no_run_values(monkeypatch)
    query = {"runs": [pypsa_run, stand_in_run], "measures": ["sunshin_hours"]}

    # Act
    response = post(client, "/api/runs:compare", query)

    # Assert
    assert response.status_code == 422, response.text


def test_a_language_function_wins_over_a_measure_of_the_same_name(
    client: TestClient, stand_in_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(
        _StandInFramework, "measures", property(lambda _: (_SUNSHINE, _WITHDRAWAL, _SUM))
    )
    text = "sum(sunshine_hours(Generator), over=components)"
    body = {"derived_values": [{"name": "x", "expression": text}]}

    # Act
    answer = _expect_ok(
        post(client, f"/api/runs/{stand_in_run}/derived-values:calculate", body)
    ).json()

    # Assert
    (result,) = answer["derived_values"]
    assert result["problem"] is None, result
    assert [row["total"] for row in result["value"]["rows"]] == [7.5]


def test_a_third_frameworks_own_formula_built_in_is_served_checked_and_calculated(
    client: TestClient, stand_in_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(_StandInFramework, "built_ins", property(lambda _: (_SUNSHINE_DAYS,)))
    body = {"derived_values": [{"name": "x", "expression": "2 * sunshine_days(Generator)"}]}

    # Act
    served = _expect_ok(get(client, f"/api/frameworks/{_STAND_IN}/measures")).json()
    problems = _check(client, "sunshine_days(Generator)")
    answer = _expect_ok(
        post(client, f"/api/runs/{stand_in_run}/derived-values:calculate", body)
    ).json()

    # Assert
    described = _find(served["built_ins"], "sunshine_days")
    assert (described["unit"], described["dimensions"]) == ("d", ["components"])
    assert problems == []
    (result,) = answer["derived_values"]
    assert result["problem"] is None, result
    assert [row["total"] for row in result["value"]["rows"]] == [0.625]


def test_a_third_framework_has_capacity_factor_once_it_declares_supply_and_optimal_capacity(
    client: TestClient, stand_in_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    declared = (_SUNSHINE, _WITHDRAWAL, _SUPPLY, _OPTIMAL_CAPACITY)
    monkeypatch.setattr(_StandInFramework, "measures", property(lambda _: declared))

    # Act
    served = _expect_ok(get(client, f"/api/frameworks/{_STAND_IN}/measures")).json()
    problems = _check(client, "capacity_factor(Generator)")

    # Assert
    described = _find(served["built_ins"], "capacity_factor")
    assert (described["unit"], described["dimensions"]) == ("p.u.", ["components"])
    assert problems == []


def test_a_third_framework_has_no_capacity_factor_before_it_declares_what_that_reads(
    client: TestClient, stand_in_run: str
) -> None:
    # Arrange
    body = {"derived_values": [{"name": "x", "expression": "capacity_factor(Generator)"}]}

    # Act
    served = _expect_ok(get(client, f"/api/frameworks/{_STAND_IN}/measures")).json()
    problems = _check(client, "capacity_factor(Generator)")
    answer = _expect_ok(
        post(client, f"/api/runs/{stand_in_run}/derived-values:calculate", body)
    ).json()

    # Assert
    assert "capacity_factor" not in [held["name"] for held in served["built_ins"]]
    assert problems == [
        f"`capacity_factor` is not a function or a measure of a {_STAND_IN} network."
    ]
    (result,) = answer["derived_values"]
    assert result["value"] is None
    assert result["problem"] is not None


def _build_own(name: str, formula: str, types: frozenset[str]) -> BuiltIn:
    return BuiltIn(
        name=name,
        description="A built-in of the test's own.",
        unit="h",
        formula=formula,
        component_types=types,
    )


_MALFORMED = (
    _build_own("unclosed", "sunshine_hours({components}", frozenset({"Generator"})),
    _build_own("loop_a", "loop_b({components})", frozenset({"Generator"})),
    _build_own("loop_b", "loop_a({components})", frozenset({"Generator"})),
    _build_own("of_nothing", "sunshine_hours({components})", frozenset()),
)


@pytest.mark.parametrize("call", ["unclosed()", "loop_a(Generator)", "of_nothing()"])
def test_a_malformed_built_in_is_left_out_and_its_call_refused_as_not_yet(
    client: TestClient, stand_in_run: str, monkeypatch: pytest.MonkeyPatch, call: str
) -> None:
    # Arrange
    declared = (_SUNSHINE_DAYS, *_MALFORMED)
    monkeypatch.setattr(_StandInFramework, "built_ins", property(lambda _: declared))
    name = call.split("(")[0]

    # Act
    served = _expect_ok(get(client, f"/api/frameworks/{_STAND_IN}/measures")).json()
    problems = _check(client, call)

    # Assert
    assert [held["name"] for held in served["built_ins"]] == [
        "sunshine_days",
        "total_timestep_weight",
        "objective",
    ]
    assert problems == [f"`{name}` can't be used in a derived value yet."]


def test_a_built_in_whose_types_read_a_value_over_time_and_a_fixed_one_is_refused(
    client: TestClient, stand_in_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    facts = {
        "Generator": AttributeFacts(AttributeKind.INPUT, True),
        "Bus": AttributeFacts(AttributeKind.INPUT, False),
    }
    monkeypatch.setattr(
        _StandInLookup,
        "find_attribute",
        lambda self, component_type, attribute: facts.get(component_type),
    )
    mixed = _build_own("mixed", "{components}.p_max_pu", frozenset({"Generator", "Bus"}))
    monkeypatch.setattr(_StandInFramework, "built_ins", property(lambda _: (mixed,)))

    # Act
    problems = _check(client, "mixed()")

    # Assert
    assert problems == ["`mixed` can't be used in a derived value yet."]


def test_a_framework_with_no_value_lookup_serves_only_the_built_ins_it_can_describe(
    client: TestClient, stand_in_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(_StandInFramework, "find_value_lookup", lambda self, network: None)
    monkeypatch.setattr(
        _StandInFramework, "built_ins", property(lambda _: (_SUNSHINE_DAYS, _DOUBLE_AVAILABILITY))
    )

    # Act
    served = _expect_ok(get(client, f"/api/frameworks/{_STAND_IN}/measures")).json()
    problems = _check(client, "double_availability(Generator)")

    # Assert
    assert _find(served["built_ins"], "sunshine_days")["dimensions"] == ["components"]
    assert "double_availability" not in [held["name"] for held in served["built_ins"]]
    assert problems == ["`double_availability` can't be used in a derived value yet."]


def test_a_measure_on_an_unsolved_network_needs_a_solve_when_each_read_builds_it_anew(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(
        _StandInFramework, "measures", property(lambda _: (replace(_SUNSHINE), _WITHDRAWAL))
    )
    network = "stand-in-unsolved"
    _expect_ok(create_network(client, network=network, framework=_STAND_IN, timesteps=_TIMESTEPS))
    url = f"{network_url(network=network)}/values:query"

    # Act
    response = post(client, url, {"expression": "sunshine_hours(Generator)"})

    # Assert
    assert response.status_code == 409, response.text
    assert response.json()["type"] == "/problems/network-not-solved"


def test_a_language_function_on_an_unsolved_network_reads_no_measure_of_its_name(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    declared = (_SUNSHINE, _WITHDRAWAL, _SUM, _TOTAL_TIMESTEP_WEIGHT)
    monkeypatch.setattr(_StandInFramework, "measures", property(lambda _: declared))
    network = "stand-in-unsolved"
    _expect_ok(create_network(client, network=network, framework=_STAND_IN, timesteps=_TIMESTEPS))
    url = f"{network_url(network=network)}/values:query"

    # Act
    summed = _expect_ok(post(client, url, {"expression": "sum(2)"})).json()
    weight = _expect_ok(post(client, url, {"expression": "total_timestep_weight()"})).json()

    # Assert
    assert [held["values"] for held in summed["series"]] == [[2.0]]
    assert weight["unit"] is None


@pytest.mark.parametrize(("money_weighting_name", "expected"), [("money_hours", 2.0), (None, 4.0)])
@pytest.mark.parametrize("group_by", [["component"], ["component_type"]])
def test_a_values_query_averages_money_by_the_weighting_the_framework_names(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    group_by: list[str],
    money_weighting_name: str | None,
    expected: float,
) -> None:
    # Arrange
    declared = {
        "measures": (_TOLL,),
        "snapshot_weighting_names": ("energy_hours", "money_hours"),
        "energy_weighting_name": "energy_hours",
        "money_weighting_name": money_weighting_name,
    }
    for name, value in declared.items():
        monkeypatch.setattr(_StandInFramework, name, value, raising=False)
    network = network_url(network="tolled")
    _expect_ok(create_network(client, network="tolled", framework=_STAND_IN, timesteps=_TIMESTEPS))
    weightings = {"energy_hours": [5.0, 5.0], "money_hours": [1.0, 3.0]}
    _expect_ok(put(client, f"{network}/snapshot-weightings", {"weightings": weightings}))
    for response in add_components(
        client, ({"component_type": "Generator", "name": "g1"},), network="tolled"
    ):
        _expect_ok(response)
    run_id = _expect_ok(post(client, f"{network}/runs", {})).json()["id"]
    assert poll_until_terminal(client, run_id).json()["status"] == "succeeded"
    body = {"expression": "toll(Generator)", "group_by": group_by, "over_time": "mean"}

    # Act
    answer = _expect_ok(post(client, f"{network}/values:query", body)).json()

    # Assert
    assert [held["values"] for held in answer["series"]] == [[expected]]
