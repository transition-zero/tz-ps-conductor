"""Which value rows a series read asks PostgreSQL for, given the series the caller wants.

The read filters the rows it gets with ``SeriesSelection.is_selected``, so a selection here
must ask for at least every row that filter keeps.
"""

from __future__ import annotations

from datetime import UTC, datetime

from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import (
    _build_value_selection,
)
from tz_ps_models import (
    ComponentKey,
    NetworkKey,
    NetworkRecord,
    SeriesSelection,
    VersionId,
    VersionInfo,
)

KEY = NetworkKey(project="acme", name="baseline")
UNCOUNTED = ""


def _build_record(*stored_types: str) -> NetworkRecord:
    return NetworkRecord(
        key=KEY,
        framework_name="pypsa",
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
        metadata={},
        version=VersionInfo(
            version_id=VersionId("1"),
            version_number=1,
            title="create network",
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
        ),
        component_counts=dict.fromkeys(stored_types, 1),
    )


def test_a_read_of_every_series_asks_for_every_row() -> None:
    selected = _build_value_selection(None, _build_record("Generator", "Load"))

    assert selected.component_types is None
    assert selected.components is None
    assert selected.columns is None


def test_a_read_narrowed_by_type_asks_for_each_stored_spelling_of_it() -> None:
    selection = SeriesSelection(component_types=frozenset({"Generator"}))

    selected = _build_value_selection(selection, _build_record("Generator", " generator", "Load"))

    assert selected.component_types == frozenset({"Generator", " generator"})


def test_a_read_narrowed_by_type_leaves_the_other_types_rows_unread() -> None:
    selection = SeriesSelection(component_types=frozenset({"Generator"}))

    selected = _build_value_selection(selection, _build_record("Generator", "Load"))

    assert selected.component_types == frozenset({"Generator"})


def test_a_read_narrowed_by_name_names_that_component_under_each_selected_type() -> None:
    selection = SeriesSelection(
        component_types=frozenset({"Generator"}), component_names=frozenset({"gas"})
    )

    selected = _build_value_selection(selection, _build_record("Generator", "Load"))

    assert ComponentKey("gas", "Generator") in (selected.components or [])
    assert ComponentKey("gas", "Load") not in (selected.components or [])


def test_a_read_narrowed_by_name_alone_names_it_under_every_stored_type() -> None:
    selection = SeriesSelection(component_names=frozenset({"gas"}))

    selected = _build_value_selection(selection, _build_record("Generator", "Load"))

    assert {ComponentKey("gas", "Generator"), ComponentKey("gas", "Load")} <= set(
        selected.components or []
    )


def test_a_read_narrowed_by_attribute_asks_for_that_attribute_of_each_stored_type() -> None:
    selection = SeriesSelection(attributes=frozenset({"p_max_pu"}))

    selected = _build_value_selection(selection, _build_record("Generator", "Load"))

    assert {
        component_type: columns.attributes
        for component_type, columns in (selected.columns or {}).items()
        if component_type != UNCOUNTED
    } == {
        "Generator": frozenset({"p_max_pu"}),
        "Load": frozenset({"p_max_pu"}),
    }


def test_a_read_of_a_type_the_record_does_not_count_asks_for_no_row() -> None:
    selection = SeriesSelection(component_types=frozenset({"Widget"}))

    selected = _build_value_selection(selection, _build_record("Generator"))

    assert selected.component_types == frozenset()


def test_a_narrowing_by_name_asks_for_the_rows_of_the_uncounted_component_type() -> None:
    selection = SeriesSelection(component_names=frozenset({"gas"}))

    selected = _build_value_selection(selection, _build_record("Generator"))

    assert ComponentKey("gas", UNCOUNTED) in (selected.components or [])


def test_a_narrowing_by_attribute_asks_for_the_rows_of_the_uncounted_component_type() -> None:
    selection = SeriesSelection(attributes=frozenset({"p_max_pu"}))

    selected = _build_value_selection(selection, _build_record("Generator"))

    assert UNCOUNTED in (selected.columns or {})


def test_a_read_that_names_the_uncounted_component_type_asks_for_its_rows() -> None:
    selection = SeriesSelection(component_types=frozenset({UNCOUNTED}))

    selected = _build_value_selection(selection, _build_record("Generator"))

    assert selected.component_types == frozenset({UNCOUNTED})


def test_a_name_holding_the_nul_character_asks_for_every_row() -> None:
    selection = SeriesSelection(component_names=frozenset({"gas\x00"}))

    selected = _build_value_selection(selection, _build_record("Generator"))

    assert selected.components is None
    assert selected.component_types is None


def test_an_attribute_holding_the_nul_character_asks_for_every_row() -> None:
    selection = SeriesSelection(attributes=frozenset({"p_max_pu\x00"}))

    selected = _build_value_selection(selection, _build_record("Generator"))

    assert selected.columns is None


def test_a_name_holding_a_lone_surrogate_asks_for_every_row() -> None:
    """A lone surrogate cannot be encoded as UTF-8, so the driver refuses it as a bound
    value where it never named a stored row."""
    selection = SeriesSelection(component_names=frozenset({"gas\ud800"}))

    selected = _build_value_selection(selection, _build_record("Generator"))

    assert selected.components is None
