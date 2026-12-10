from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime

import pytest
from pydantic import ValidationError
from tz_ps_models import (
    ComponentModel,
    ExportRequest,
    ImportRequest,
    NamedModel,
    NetworkModel,
    NetworkRef,
    NulCharacterError,
    Parameter,
    ProjectModel,
    RequiredStep,
    StepRecord,
    VersionId,
    WorkflowRunRecord,
    WorkflowRunRequest,
    normalise_timesteps,
    validate_storable_text,
)

NUL = "\x00"
_STARTED_AT = datetime(2030, 1, 1, tzinfo=UTC)


def _build_network(**fields: object) -> NetworkModel:
    return NetworkModel.model_validate({"name": "baseline", "framework_name": "pypsa", **fields})


def _build_generator(**attributes: object) -> ComponentModel:
    return ComponentModel.model_validate(
        {"name": "gas", "component_type": "Generator", **attributes}
    )


def _build_step(**fields: object) -> StepRecord:
    return StepRecord.model_validate(
        {"step_key": "solve", "status": "failed", "started_at": _STARTED_AT, **fields}
    )


def _build_required_step(**fields: object) -> RequiredStep:
    return RequiredStep.model_validate(
        {"name": "solve", "version": 1, "module": "steps.solve", "package": "steps", **fields}
    )


def _build_request(**fields: object) -> WorkflowRunRequest:
    return WorkflowRunRequest.model_validate({"code_hash": "ab12", "values": {}, **fields})


def _build_workflow_run(**fields: object) -> WorkflowRunRecord:
    return WorkflowRunRecord.model_validate(
        {
            "run_id": "r1",
            "request": {"code_hash": "ab12", "values": {}},
            "status": "queued",
            "created_at": _STARTED_AT,
            **fields,
        }
    )


def _describe_network() -> None:
    _build_network().description = f"2030{NUL}"


def _set_generator_carrier() -> None:
    _build_generator().carrier = f"gas{NUL}"


def _find_nul_character_error(raised: Exception) -> NulCharacterError | None:
    if isinstance(raised, NulCharacterError):
        return raised
    if not isinstance(raised, ValidationError):
        return None
    causes = [error.get("ctx", {}).get("error") for error in raised.errors()]
    return next((cause for cause in causes if isinstance(cause, NulCharacterError)), None)


@pytest.mark.parametrize(
    "store",
    [
        pytest.param(lambda: validate_storable_text(f"a{NUL}b"), id="the check itself"),
        pytest.param(lambda: NamedModel(name=f"gas{NUL}"), id="a name"),
        pytest.param(
            lambda: ComponentModel(name=f"gas{NUL}", component_type="Generator"),
            id="a component name",
        ),
        pytest.param(
            lambda: ProjectModel(name="acme", description=f"2030{NUL}"), id="a project description"
        ),
        pytest.param(lambda: _build_network(description=f"2030{NUL}"), id="a network description"),
        pytest.param(_describe_network, id="a network description assigned"),
        pytest.param(lambda: _build_network(framework_name=f"pypsa{NUL}"), id="a framework name"),
        pytest.param(lambda: _build_network(timesteps=["t0", f"t{NUL}"]), id="a timestep label"),
        pytest.param(lambda: normalise_timesteps(["t0", f"t{NUL}"]), id="a normalised timestep"),
        pytest.param(lambda: _build_network(metadata={f"cost{NUL}": 1.0}), id="a metadata key"),
        pytest.param(lambda: _build_network(metadata={"label": f"a{NUL}"}), id="a metadata value"),
        pytest.param(lambda: _build_generator(**{f"p{NUL}": 1.0}), id="an attribute name"),
        pytest.param(lambda: _build_generator(carrier=f"gas{NUL}"), id="an attribute value"),
        pytest.param(_set_generator_carrier, id="an attribute value assigned"),
        pytest.param(lambda: _build_generator(unmapped={f"col{NUL}": 1.0}), id="an unmapped key"),
        pytest.param(lambda: _build_generator(unmapped={"col": f"a{NUL}"}), id="an unmapped value"),
        pytest.param(
            lambda: ComponentModel(name="gas", component_type=f"Generator{NUL}"),
            id="a component type",
        ),
        pytest.param(
            lambda: Parameter(attribute=f"p{NUL}", values=(1.0,)), id="a parameter attribute"
        ),
        pytest.param(lambda: NetworkRef(project=f"acme{NUL}", name="n"), id="a run's project"),
        pytest.param(lambda: NetworkRef(project="acme", name=f"n{NUL}"), id="a run's network"),
        pytest.param(lambda: _build_step(step_key=f"solve{NUL}"), id="a step key"),
        pytest.param(lambda: _build_step(error_type=f"Error{NUL}"), id="a step's error type"),
        pytest.param(lambda: _build_step(error_message=f"a{NUL}"), id="a step's error message"),
        pytest.param(lambda: _build_step(detail=f"a{NUL}"), id="a step's detail"),
        pytest.param(lambda: _build_step(item=f"gas{NUL}"), id="a pass's item"),
        pytest.param(lambda: _build_step(item={"name": f"a{NUL}"}), id="a nested item"),
        pytest.param(lambda: _build_required_step(name=f"solve{NUL}"), id="a required step name"),
        pytest.param(lambda: _build_required_step(module=f"m{NUL}"), id="a required step module"),
        pytest.param(lambda: _build_required_step(package=f"p{NUL}"), id="a required step package"),
        pytest.param(lambda: _build_request(code_hash=f"ab{NUL}"), id="a code hash"),
        pytest.param(lambda: _build_request(project=f"Demo{NUL}"), id="a workflow run's project"),
        pytest.param(lambda: _build_request(workflow_name=f"raise-gas{NUL}"), id="a workflow name"),
        pytest.param(lambda: _build_request(values={f"x{NUL}": 1}), id="a variable name"),
        pytest.param(lambda: _build_request(values={"x": f"a{NUL}"}), id="a variable value"),
        pytest.param(
            lambda: _build_request(values={"x": [{"label": f"a{NUL}"}]}), id="a nested value"
        ),
        pytest.param(lambda: _build_request(values={"x": {f"label{NUL}": 1}}), id="a nested key"),
        pytest.param(
            lambda: _build_request(solve_params={"PyPSA": {"solver": f"highs{NUL}"}}),
            id="a solve param",
        ),
        pytest.param(
            lambda: _build_request(solve_params={f"PyPSA{NUL}": {}}), id="a solve params framework"
        ),
        pytest.param(lambda: _build_workflow_run(run_id=f"r{NUL}"), id="a workflow run id"),
        pytest.param(lambda: _build_workflow_run(note=f"a{NUL}"), id="a workflow run note"),
        pytest.param(lambda: _build_workflow_run(executor_id=f"e{NUL}"), id="an executor id"),
        pytest.param(lambda: _build_import_request(), id="an imported file's name"),
        pytest.param(lambda: _build_export_request(), id="an exported version"),
    ],
)
def test_no_stored_text_may_hold_the_nul_character(store: Callable[[], object]) -> None:
    # Act
    with pytest.raises(ValueError) as raised:
        store()

    # Assert
    assert _find_nul_character_error(raised.value) is not None, raised.value


def test_text_without_the_nul_character_is_answered_as_given() -> None:
    # Act
    answered = validate_storable_text("2030 pathways\t\n")

    # Assert
    assert answered == "2030 pathways\t\n"


def _build_import_request() -> ImportRequest:
    return ImportRequest(
        project="acme",
        name="seville",
        framework="PyPSA",
        format="pypsa-netcdf",
        file_name=f"example{NUL}.nc",
        staged_file="a.nc",
    )


def _build_export_request() -> ExportRequest:
    return ExportRequest(
        project="acme",
        name="seville",
        version_id=VersionId(f"v{NUL}3"),
        framework="PyPSA",
        format="pypsa-netcdf",
        file_name="seville.nc",
    )
