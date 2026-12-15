"""A components change keeps the parent's answer for a figure it cannot have moved, so the
figure step neither works that figure out again nor parses the document to do it (#3196)."""

from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

# Registers the framework whose figures these changes move.
import tz_ps_pypsa  # noqa: F401
from tz_ps_datawarehouse import (
    ComponentsChange,
    DuckdbLimits,
    PutComponent,
    build_document_with_figures,
    build_figure_metadata,
)
from tz_ps_datawarehouse.adapters.outbound._components_change import (
    build_document_of_a_components_change,
)
from tz_ps_expressions import build_figure_key, version_values
from tz_ps_models import ComponentKey, ComponentModel, NetworkModel

GENERATOR_FIGURE = build_figure_key("installed_generator_capacity_by_carrier")

STORAGE_FIGURE = build_figure_key("installed_storage_capacity_by_carrier")

GAS = ComponentKey(name="gas", component_type="Generator")


def _build_component(**held: Any) -> ComponentModel:
    """A PyPSA component holds its bus, its carrier and its capacity as extra fields. The
    model declares none of them, so a type checker refuses each as an argument and the body
    goes in as a mapping."""
    body: dict[str, Any] = dict(held)
    return ComponentModel(**body)


def _build_parent(limits: DuckdbLimits) -> dict[str, Any]:
    """A stored document holding the answer to each of PyPSA's input figures."""
    model = NetworkModel(name="baseline", framework_name="pypsa")
    model.timesteps = ("t0", "t1")
    for component in (
        _build_component(name="wind", component_type="Carrier"),
        _build_component(name="b0", component_type="Bus"),
        _build_component(
            name="gas", component_type="Generator", bus="b0", carrier="wind", p_nom=4.0
        ),
        _build_component(name="battery", component_type="StorageUnit", bus="b0", p_nom=7.0),
        _build_component(name="town", component_type="Load", bus="b0", p_set=1.0),
    ):
        model.add_or_replace(component)
    return build_document_with_figures(
        model.serialize_with_series_lengths(),
        read_series=None,
        read_run_values=None,
        fills_results=False,
        limits=limits,
    )


def _build_written_document(parent: Mapping[str, Any], change: ComponentsChange) -> dict[str, Any]:
    """The document a write whose whole content is ``change`` stores, which is the call
    each JSON adapter makes for one."""
    return build_document_of_a_components_change(parent, change, change)


def _build_put(**held: Any) -> ComponentsChange:
    return ComponentsChange(put_components=(PutComponent(_build_component(**held)),))


def _calculate_figure_value(
    document: Mapping[str, Any], key: str, limits: DuckdbLimits
) -> float | None:
    """What the figure step answers for the document the change built, which is the number
    a reader sees where the change carried nothing."""
    filled = build_figure_metadata(
        document, read_series=None, read_run_values=None, fills_results=False, limits=limits
    )
    value = json.loads(filled[key])["value"]
    return None if value is None else float(value)


def _read_figures(document: Mapping[str, Any]) -> dict[str, str]:
    return {
        key: value for key, value in (document.get("metadata") or {}).items() if "figure" in key
    }


@pytest.fixture
def limits(tmp_path: Path) -> DuckdbLimits:
    return DuckdbLimits.build_default(tmp_path)


@pytest.fixture
def parent(limits: DuckdbLimits) -> dict[str, Any]:
    return _build_parent(limits)


def test_the_parent_answers_both_input_figures(parent: dict[str, Any]) -> None:
    assert sorted(_read_figures(parent)) == sorted((GENERATOR_FIGURE, STORAGE_FIGURE))


def test_a_change_to_a_type_no_figure_reads_keeps_both_answers(parent: dict[str, Any]) -> None:
    # Arrange
    change = _build_put(name="town", component_type="Load", bus="b0", p_set=3.0)

    # Act
    built = _build_written_document(parent, change)

    # Assert
    assert _read_figures(built) == _read_figures(parent)


def test_a_change_to_another_attribute_of_a_type_a_figure_reads_drops_that_answer(
    parent: dict[str, Any], limits: DuckdbLimits
) -> None:
    """PyPSA counts the components whose `active` is not False, so a figure over a
    generator's capacity follows an attribute its own expression never names."""
    # Arrange
    change = _build_put(
        name="gas",
        component_type="Generator",
        bus="b0",
        carrier="wind",
        p_nom=4.0,
        active=False,
    )

    # Act
    built = _build_written_document(parent, change)

    # Assert
    assert sorted(_read_figures(built)) == [STORAGE_FIGURE]
    assert _calculate_figure_value(built, GENERATOR_FIGURE, limits) == 0.0


def test_a_change_to_a_type_a_figure_reads_under_another_casing_drops_that_answer(
    parent: dict[str, Any],
) -> None:
    """A network answers a component under any casing of its type, so the figure reads
    this one whatever the change spells."""
    # Arrange
    change = _build_put(name="gas", component_type="generator", bus="b0", carrier="wind", p_nom=9.0)

    # Act
    built = _build_written_document(parent, change)

    # Assert
    assert sorted(_read_figures(built)) == [STORAGE_FIGURE]


def test_an_answer_the_parent_holds_no_number_for_is_not_carried(
    parent: dict[str, Any], limits: DuckdbLimits
) -> None:
    """The parent refused the figure on the values it held. The child may hold what that
    version refused, so it works the figure out rather than keeping the refusal for ever.
    """
    # Arrange
    refused = json.loads(parent["metadata"][GENERATOR_FIGURE])
    refused["value"] = None
    refused["rows"] = None
    parent["metadata"][GENERATOR_FIGURE] = json.dumps(refused)
    change = _build_put(name="town", component_type="Load", bus="b0", p_set=3.0)

    # Act
    built = _build_written_document(parent, change)

    # Assert
    assert sorted(_read_figures(built)) == [STORAGE_FIGURE]
    assert _calculate_figure_value(built, GENERATOR_FIGURE, limits) == 4.0


def test_a_change_to_the_value_a_figure_sums_drops_that_answer(parent: dict[str, Any]) -> None:
    # Arrange
    change = _build_put(name="gas", component_type="Generator", bus="b0", carrier="wind", p_nom=9.0)

    # Act
    built = _build_written_document(parent, change)

    # Assert
    assert sorted(_read_figures(built)) == [STORAGE_FIGURE]


def test_a_change_to_the_attribute_a_figure_groups_by_drops_that_answer(
    parent: dict[str, Any],
) -> None:
    # Arrange
    parent["components"].append(
        ComponentModel(name="sun", component_type="Carrier").serialize_stored_body("json")
    )
    change = _build_put(name="gas", component_type="Generator", bus="b0", carrier="sun", p_nom=4.0)

    # Act
    built = _build_written_document(parent, change)

    # Assert
    assert sorted(_read_figures(built)) == [STORAGE_FIGURE]


def test_a_component_a_figure_reads_that_the_change_adds_drops_that_answer(
    parent: dict[str, Any],
) -> None:
    # Arrange
    change = _build_put(
        name="coal", component_type="Generator", bus="b0", carrier="wind", p_nom=1.0
    )

    # Act
    built = _build_written_document(parent, change)

    # Assert
    assert sorted(_read_figures(built)) == [STORAGE_FIGURE]


def test_a_component_a_figure_reads_that_the_change_removes_drops_that_answer(
    parent: dict[str, Any],
) -> None:
    # Arrange
    change = ComponentsChange(removed_components=frozenset({GAS}))

    # Act
    built = _build_written_document(parent, change)

    # Assert
    assert sorted(_read_figures(built)) == [STORAGE_FIGURE]


def test_a_rename_inside_a_type_a_figure_reads_drops_that_answer(parent: dict[str, Any]) -> None:
    """A rename arrives as a removal and a put, and it is what moves a row between the
    groups of a grouped figure with no attribute of any row changing."""
    # Arrange
    change = ComponentsChange(
        removed_components=frozenset({GAS}),
        put_components=(
            PutComponent(
                _build_component(
                    name="gas2", component_type="Generator", bus="b0", carrier="wind", p_nom=4.0
                )
            ),
        ),
    )

    # Act
    built = _build_written_document(parent, change)

    # Assert
    assert sorted(_read_figures(built)) == [STORAGE_FIGURE]


def test_a_change_that_moves_no_figure_parses_no_document(
    parent: dict[str, Any], limits: DuckdbLimits
) -> None:
    """Both answers travel with the document, so the figure step has nothing outstanding
    and never builds the model a figure would read."""
    # Arrange
    change = _build_put(name="town", component_type="Load", bus="b0", p_set=3.0)
    built = _build_written_document(parent, change)

    # Act
    def refuse(document: Mapping[str, Any]) -> NetworkModel:
        raise AssertionError("the figure step parsed the document")

    with patch.object(version_values, "parse_network_without_series", refuse):
        outstanding = build_figure_metadata(
            built, read_series=None, read_run_values=None, fills_results=False, limits=limits
        )

    # Assert
    assert outstanding == {}
