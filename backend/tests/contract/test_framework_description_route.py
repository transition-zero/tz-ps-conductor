from __future__ import annotations

from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from tz_ps_models import (
    ComponentType,
    FieldReference,
    ParameterGroup,
    PortFamily,
    ReferenceKind,
    RunMethod,
    StandardType,
)
from tz_ps_models.expressions import AttributeKind

from tests.support.api_client import build_client
from tests.support.stub_frameworks import (
    DeclaringFramework,
    build_parameter_type,
    install_framework,
)

_STUB = "stub-fw"
_FRAMEWORK = f"/api/frameworks/{_STUB}"


def _build_bus(*, family: bool = False) -> ComponentType:
    return ComponentType(
        name="Bus",
        url_token="buses",
        framework_name=_STUB,
        parameter_types=(build_parameter_type(_STUB, "v_nom", "before"),),
        port_families=(
            (PortFamily(name="port", base="v_nom", input=True, pattern=r"^port\d+(?![\s\S])"),)
            if family
            else ()
        ),
    )


def _read(client: TestClient, path: str, etag: str | None = None) -> Any:
    headers = {} if etag is None else {"If-None-Match": etag}
    return client.get(path, headers=headers)


def _read_body(client: TestClient, path: str) -> dict[str, Any]:
    response = _read(client, path)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _find_field(body: dict[str, Any], name: str) -> dict[str, Any]:
    (field,) = [held for held in body["fields"] if held["name"] == name]
    return dict(field)


def test_a_field_whose_framework_states_nothing_carries_nulls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    install_framework(monkeypatch, DeclaringFramework(_STUB, (_build_bus(),)))

    with ExitStack() as stack:
        client = build_client(stack)

        # Act
        body = _read_body(client, f"{_FRAMEWORK}/component-types/buses")

    # Assert
    field = _find_field(body, "v_nom")
    stated = ("unit", "default", "required", "curve", "references", "default_rank", "group")
    assert {key: field[key] for key in (*stated, "paired_input")} == dict.fromkeys(
        (*stated, "paired_input")
    )
    assert body["port_families"] == []
    assert body["referenced_by"] == []


def test_a_field_carries_its_group_and_an_output_the_input_it_sits_after(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    capacity = ParameterGroup("capacity")
    generator = ComponentType(
        name="Generator",
        url_token="generators",
        framework_name=_STUB,
        parameter_types=(
            build_parameter_type(_STUB, "p_nom", "the input").model_copy(
                update={"group": capacity}
            ),
            build_parameter_type(_STUB, "p_nom_opt", "the output").model_copy(
                update={
                    "is_output_field": True,
                    "kind": AttributeKind.RESULT,
                    "group": capacity,
                    "paired_input": "p_nom",
                }
            ),
        ),
    )
    install_framework(monkeypatch, DeclaringFramework(_STUB, (generator,)))

    with ExitStack() as stack:
        client = build_client(stack)

        # Act
        body = _read_body(client, f"{_FRAMEWORK}/component-types/generators")

    # Assert
    assert [(field["name"], field["group"], field["paired_input"]) for field in body["fields"]] == [
        ("p_nom", "capacity", None),
        ("p_nom_opt", "capacity", "p_nom"),
    ]


def test_a_family_whose_framework_gives_no_members_reads_as_its_name_and_an_ellipsis(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    install_framework(monkeypatch, DeclaringFramework(_STUB, (_build_bus(family=True),)))

    with ExitStack() as stack:
        client = build_client(stack)

        # Act
        body = _read_body(client, f"{_FRAMEWORK}/component-types/buses")

    # Assert
    assert [family["members"] for family in body["port_families"]] == ["port…"]


def test_a_type_read_moves_its_etag_when_only_a_familys_members_change(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    stub = DeclaringFramework(_STUB, (_build_bus(family=True),))
    install_framework(monkeypatch, stub)
    path = f"{_FRAMEWORK}/component-types/buses"

    with ExitStack() as stack:
        client = build_client(stack)
        first = _read(client, path)
        stub.declared = tuple(
            declared.model_copy(
                update={
                    "port_families": tuple(
                        family.model_copy(update={"members": "port2, port3, …"})
                        for family in declared.port_families
                    )
                }
            )
            for declared in stub.declared
        )

        # Act
        again = _read(client, path, first.headers["ETag"])

    # Assert
    assert again.status_code == 200, again.text
    assert again.headers["ETag"] != first.headers["ETag"]


def test_a_types_referrers_are_in_url_token_order_whatever_order_the_framework_declares(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    naming = build_parameter_type(_STUB, "bus", "names the bus").model_copy(
        update={
            "references": FieldReference(kind=ReferenceKind.COMPONENT, component_types=("Bus",))
        }
    )
    declared = tuple(
        ComponentType(
            name=name, url_token=url_token, framework_name=_STUB, parameter_types=(naming,)
        )
        # Declared, and named, in the opposite order to their url tokens.
        for name, url_token in (("Tech", "techs"), ("TechNode", "tech_nodes"))
    )
    bus = ComponentType(name="Bus", url_token="buses", framework_name=_STUB)
    install_framework(monkeypatch, DeclaringFramework(_STUB, (*declared, bus)))

    with ExitStack() as stack:
        client = build_client(stack)

        # Act
        body = _read_body(client, f"{_FRAMEWORK}/component-types/buses")

    # Assert
    assert [
        f"{referrer['component_type']}.{referrer['field']}" for referrer in body["referenced_by"]
    ] == ["TechNode.bus", "Tech.bus"]


_TYPE_READS = (
    f"{_FRAMEWORK}/component-types",
    f"{_FRAMEWORK}/component-types/buses",
    f"{_FRAMEWORK}/component-types/buses/standard-types",
)


@pytest.mark.parametrize("path", _TYPE_READS)
def test_a_type_read_moves_its_etag_when_a_field_is_described_differently(
    monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    # Arrange
    stub = DeclaringFramework(_STUB, (_build_bus(),))
    install_framework(monkeypatch, stub)

    with ExitStack() as stack:
        client = build_client(stack)
        first = _read(client, path)
        stub.declared = tuple(
            declared.model_copy(
                update={"parameter_types": (build_parameter_type(_STUB, "v_nom", "after"),)}
            )
            for declared in stub.declared
        )

        # Act
        again = _read(client, path, first.headers["ETag"])

    # Assert
    assert again.status_code == 200, again.text
    assert again.headers["ETag"] != first.headers["ETag"]


@pytest.mark.parametrize("path", _TYPE_READS)
def test_a_type_read_moves_its_etag_when_the_standard_types_change(
    monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    # Arrange
    stub = DeclaringFramework(_STUB, (_build_bus(),))
    install_framework(monkeypatch, stub)

    with ExitStack() as stack:
        client = build_client(stack)
        first = _read(client, path)
        stub.catalogue["Bus"] = (StandardType(name="shipped", values={"f_nom": 50.0}),)

        # Act
        again = _read(client, path, first.headers["ETag"])

    # Assert
    assert again.status_code == 200, again.text
    assert again.headers["ETag"] != first.headers["ETag"]


def test_a_framework_that_provides_no_measures_publishes_none(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    install_framework(monkeypatch, DeclaringFramework("plain-fw", (_build_bus(),)))

    with ExitStack() as stack:
        client = build_client(stack)

        # Act
        body = _read_body(client, "/api/frameworks/plain-fw/measures")

    # Assert
    assert body == {"measures": [], "built_ins": []}


def test_the_methods_move_their_etag_when_a_method_is_labelled_differently(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    stub = DeclaringFramework(
        _STUB, declared_methods=(RunMethod(name="solve", label="Before", description="Solves."),)
    )
    install_framework(monkeypatch, stub)
    path = f"{_FRAMEWORK}/methods"

    with ExitStack() as stack:
        client = build_client(stack)
        first = _read(client, path)
        stub.declared_methods = tuple(
            method.model_copy(update={"label": "After"}) for method in stub.declared_methods or ()
        )

        # Act
        again = _read(client, path, first.headers["ETag"])

    # Assert
    assert again.status_code == 200, again.text
    assert again.headers["ETag"] != first.headers["ETag"]
