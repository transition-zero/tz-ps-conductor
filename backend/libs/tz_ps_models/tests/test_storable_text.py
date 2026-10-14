from __future__ import annotations

from collections.abc import Callable

import pytest
from pydantic import ValidationError
from tz_ps_models import (
    ComponentModel,
    ImportRequest,
    NamedModel,
    NetworkModel,
    NetworkRef,
    NulCharacterError,
    Parameter,
    ProjectModel,
    normalise_timesteps,
    validate_storable_text,
)

NUL = "\x00"


def _build_network(**fields: object) -> NetworkModel:
    return NetworkModel.model_validate({"name": "baseline", "framework_name": "pypsa", **fields})


def _build_generator(**attributes: object) -> ComponentModel:
    return ComponentModel.model_validate(
        {"name": "gas", "component_type": "Generator", **attributes}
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
        pytest.param(lambda: _build_import_request(), id="an imported file's name"),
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
        framework="pypsa",
        file_name=f"example{NUL}.nc",
        staged_file="a.nc",
    )
