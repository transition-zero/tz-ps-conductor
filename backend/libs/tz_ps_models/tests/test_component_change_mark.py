"""Tests for the mark that says whether a component's data changed."""

from __future__ import annotations

import ast
import functools
import gc
import inspect
import textwrap
import weakref
from typing import Any

import numpy as np
import pytest
from tz_ps_models import ComponentModel
from tz_ps_models.parameter import Parameter, ValueKind


class _Gen(ComponentModel):
    series_fields = frozenset({"p_max_pu"})
    curve_fields = frozenset({"marginal_cost"})


class _Store(ComponentModel):
    series_fields = frozenset({"p_max_pu"})


class _TwoOptional(ComponentModel):
    """A type declaring two fields a component can hold unset."""

    p_nom: float | None = None
    p_nom_min: float | None = None


class _ArrayDefault(ComponentModel):
    """A type whose declared series field holds an array when the component sets nothing."""

    series_fields = frozenset({"weights"})

    weights: Any = np.array([1.0, 2.0])


class _Declared(ComponentModel):
    """A type that declares its attribute, which a generated model does, so the value sits
    in the model's fields and not in its extras."""

    p_nom: float | None = None


def _build_generator(**attributes: Any) -> _Gen:
    return _Gen(name="g", component_type="Generator", **attributes)


def test_two_components_holding_the_same_data_build_the_same_mark() -> None:
    first = _build_generator(p_nom=10.0, bus="a", unmapped={"note": "x"})
    second = _build_generator(p_nom=10.0, bus="a", unmapped={"note": "x"})

    assert first.build_change_mark() == second.build_change_mark()


def test_a_changed_attribute_changes_the_mark() -> None:
    component = _build_generator(p_nom=10.0)
    before = component.build_change_mark()

    component.p_nom = 11.0

    assert component.build_change_mark() != before


def test_a_cleared_attribute_changes_the_mark() -> None:
    component = _build_generator(p_nom=10.0, bus="a")
    before = component.build_change_mark()

    delattr(component, "p_nom")

    assert component.build_change_mark() != before


def test_the_order_the_attributes_were_written_in_does_not_change_the_mark() -> None:
    """A mapping keeps the order it was written in, and two components holding the same
    values can have been written in either order."""
    first = _build_generator(p_nom=10.0, bus="a")
    second = _build_generator(bus="a")
    second.p_nom = 10.0

    assert first.build_change_mark() == second.build_change_mark()


def test_a_mark_keeps_the_series_array_it_names() -> None:
    """The mark names an array by its identity, so it must hold the array: a mark that held
    the address alone would read a later array at that address as the same series."""
    values = np.array([1.0, 2.0])
    component = _build_generator()
    component.set_parameter(
        Parameter.model_construct(attribute="p_max_pu", values=values), check_capability=False
    )
    mark = component.build_change_mark()
    reference = weakref.ref(values)

    del values
    component.p_max_pu = [3.0, 4.0]
    gc.collect()

    assert reference() is not None
    assert mark != component.build_change_mark()


def test_a_changed_declared_field_changes_the_mark() -> None:
    component = _Declared(name="g", component_type="Generator", p_nom=10.0)
    before = component.build_change_mark()

    component.p_nom = 11.0

    assert component.build_change_mark() != before


def test_a_declared_field_written_for_the_first_time_changes_the_mark() -> None:
    """An unset field is left out of the mark, so writing one must add it."""
    component = _Declared(name="g", component_type="Generator")
    before = component.build_change_mark()

    component.p_nom = 10.0

    assert component.build_change_mark() != before


def test_an_unmapped_value_written_in_place_changes_the_mark() -> None:
    """The Calliope reader writes into ``unmapped`` rather than assigning it, so the mark
    reads that field whether or not it was ever assigned."""
    component = _Declared(name="g", component_type="Generator")
    before = component.build_change_mark()

    component.unmapped["note"] = "x"

    assert component.build_change_mark() != before


def test_a_changed_unmapped_value_changes_the_mark() -> None:
    component = _build_generator(unmapped={"note": "x"})
    before = component.build_change_mark()

    component.unmapped = {"note": "y"}

    assert component.build_change_mark() != before


def test_a_changed_constant_changes_the_mark() -> None:
    component = _build_generator()
    component.set_parameter(
        Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=[10.0])
    )
    before = component.build_change_mark()

    component.set_parameter(
        Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=[11.0])
    )

    assert component.build_change_mark() != before


def test_a_changed_curve_changes_the_mark() -> None:
    component = _build_generator(marginal_cost={1.0: 2.0, 2.0: 4.0})
    before = component.build_change_mark()

    component.marginal_cost = {1.0: 2.0, 2.0: 5.0}

    assert component.build_change_mark() != before


def test_a_curve_whose_breakpoint_moves_changes_the_mark() -> None:
    """The y values are untouched, so only the x values say that the curve moved."""
    component = _build_generator(marginal_cost={1.0: 2.0, 2.0: 4.0})
    before = component.build_change_mark()

    component.marginal_cost = {1.0: 2.0, 3.0: 4.0}

    assert component.build_change_mark() != before


def test_another_component_class_builds_another_mark() -> None:
    # Splatted: ComponentModel carries an attribute it does not declare as an extra.
    held: dict[str, Any] = {"name": "g", "component_type": "Generator", "p_nom": 10.0}
    generator = _Gen(**held)
    store = _Store(**held)

    assert generator.build_change_mark() != store.build_change_mark()


def test_a_value_that_is_not_a_number_builds_the_same_mark_as_itself() -> None:
    """NaN is not equal to NaN, and ``is_same_value`` reads two of them as one value. Each
    is built on its own here, because one NaN object is equal to itself whatever the mark
    does with it, and an update rebuilds a component's values from its stored body."""
    first = _build_generator(p_nom=float("nan"))
    second = _build_generator(p_nom=float("nan"))

    assert first == second
    assert first.build_change_mark() == second.build_change_mark()


def test_two_components_sharing_one_series_build_the_same_mark() -> None:
    values = np.array([1.0, 2.0, 3.0])
    first = _build_generator()
    second = _build_generator()
    for component in (first, second):
        component.set_parameter(
            Parameter.model_construct(attribute="p_max_pu", values=values), check_capability=False
        )

    assert first.build_change_mark() == second.build_change_mark()


def test_a_replaced_series_changes_the_mark() -> None:
    component = _build_generator()
    component.set_parameter(
        Parameter.model_construct(attribute="p_max_pu", values=np.array([1.0, 2.0])),
        check_capability=False,
    )
    before = component.build_change_mark()

    component.p_max_pu = [3.0, 4.0]

    assert component.build_change_mark() != before


def test_an_equal_series_in_another_array_changes_the_mark() -> None:
    """A series enters the mark as its array's identity, so an equal copy reads as a change.
    A save then writes a component that did not change, and drops no edit."""
    component = _build_generator()
    component.set_parameter(
        Parameter.model_construct(attribute="p_max_pu", values=np.array([1.0, 2.0])),
        check_capability=False,
    )
    before = component.build_change_mark()

    component.p_max_pu = [1.0, 2.0]

    assert component.build_change_mark() != before


def test_a_series_does_not_enter_the_mark_as_its_numbers() -> None:
    """A network read without its series' values holds a stand-in of each series' length,
    which holds no number of its own. A mark built from the numbers would expand this
    stand-in to eight gigabytes, so a mark this test can build reads none of them."""
    stand_in = np.broadcast_to(np.float64(1.0), (10**9,))
    component = _build_generator()
    component.set_parameter(
        Parameter.model_construct(attribute="p_max_pu", values=stand_in), check_capability=False
    )

    mark = component.build_change_mark()

    assert mark == component.build_change_mark()


@pytest.mark.inspects_code
def test_the_mark_reads_every_store_that_equality_reads() -> None:
    """A fourth store read by ``__eq__`` and not by the mark would let a save drop an edit.
    The mark reads one more, the set of fields that were written."""
    built = _list_stores_read(ComponentModel.build_change_mark) | _list_stores_read(
        ComponentModel._build_set_fields_mark
    )

    assert _list_stores_read(ComponentModel.__eq__) <= built


def _list_stores_read(function: Any) -> set[str]:
    tree = ast.parse(textwrap.dedent(inspect.getsource(function)))
    return {
        node.attr
        for node in ast.walk(tree)
        if isinstance(node, ast.Attribute)
        and isinstance(node.value, ast.Name)
        and node.value.id == "self"
    }


def test_a_deleted_declared_field_changes_the_mark() -> None:
    """``del`` leaves the field's name in the set pydantic keeps and takes its value out of
    the instance, so a mark that read the value would raise rather than change."""
    component = _Declared(name="g", component_type="Generator", p_nom=10.0)
    before = component.build_change_mark()

    del component.p_nom

    assert component.build_change_mark() != before


def test_a_component_built_again_from_its_stored_body_marks_its_curve_as_unchanged() -> None:
    """Loading a body builds the curve's arrays again, so a mark that read their identity
    would read every rebuilt component as changed."""
    # Arrange
    held = _build_generator(marginal_cost={1.0: 2.0, 2.0: 4.0})

    # Act
    identity = ("name", "component_type")
    again = _Gen(name="g", component_type="Generator")
    for body in held.serialize_parameters():
        stored: dict[str, Any] = {
            name: value for name, value in body.items() if name not in identity
        }
        again.add_serialized_parameter(stored)

    # Assert
    assert again.build_change_mark() == held.build_change_mark()


def test_a_declared_field_set_to_what_it_holds_unset_leaves_the_mark() -> None:
    """``__eq__`` compares the values a component holds, not which of its fields were set,
    so clearing a declared attribute the component never held changes nothing. An extra is
    not the same: a body that holds the name with no value is not the body without it, and
    ``__eq__`` says so."""
    # Arrange
    component = _Declared(name="g", component_type="Generator")
    before = component.build_change_mark()
    assert component == _Declared(name="g", component_type="Generator", p_nom=None)

    # Act
    component.p_nom = None

    # Assert
    assert component.build_change_mark() == before


def test_deleting_a_field_that_was_never_set_changes_the_mark() -> None:
    """``del`` leaves the name out of the set fields, so the count of the fields a component
    holds is what says it is gone. ``__eq__`` reads those fields, and says the same."""
    # Arrange
    component = _Declared(name="g", component_type="Generator")
    before = component.build_change_mark()

    # Act
    del component.p_nom

    # Assert
    assert component != _Declared(name="g", component_type="Generator")
    assert component.build_change_mark() != before


def test_two_components_missing_different_unset_fields_build_different_marks() -> None:
    """Neither field was ever set, so neither deletion reaches the set fields. A count of
    what a component holds says that one is gone, not which one, and ``__eq__`` reads
    which."""
    # Arrange
    one = _TwoOptional(name="g", component_type="Generator")
    two = _TwoOptional(name="g", component_type="Generator")

    # Act
    del one.p_nom
    del two.p_nom_min

    # Assert
    assert one != two
    assert one.build_change_mark() != two.build_change_mark()


def test_a_cached_property_does_not_hide_a_deleted_field() -> None:
    """A cached property writes ``__dict__`` too, so a count of what a component holds
    would read the slot it fills as the deleted field."""

    class _Cached(_TwoOptional):
        @functools.cached_property
        def doubled(self) -> float:
            return 2.0

    # Arrange
    one = _Cached(name="g", component_type="Generator")
    two = _Cached(name="g", component_type="Generator")
    assert one.doubled == two.doubled

    # Act
    del one.p_nom
    del two.p_nom_min

    # Assert
    assert one != two
    assert one.build_change_mark() != two.build_change_mark()


def test_a_field_whose_default_is_an_array_marks_rather_than_raising() -> None:
    """``numpy`` answers an array for ``==``, so a plain comparison against such a default
    would raise before the component could be edited."""
    # Arrange
    default = _ArrayDefault(component_type="Store", name="held")
    changed = _ArrayDefault(component_type="Store", name="held", weights=np.array([3.0, 4.0]))
    same = _ArrayDefault(component_type="Store", name="held", weights=np.array([1.0, 2.0]))

    # Act
    marks = [component.build_change_mark() for component in (default, changed, same)]

    # Assert
    assert marks[0] != marks[1]
    assert marks[0] == marks[2]
