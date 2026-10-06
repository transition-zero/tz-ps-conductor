from __future__ import annotations

import pytest
import tz_ps_models
from tz_ps_models import errors, values


def test_a_value_shape_error_carries_a_failure_per_refused_attribute() -> None:
    failures = (
        errors.AttributeFailure("p_nomm", "not declared"),
        errors.AttributeFailure("bus", "required"),
    )

    error = errors.ValueShapeError("two refused", failures)

    assert isinstance(error, errors.ModelsError)
    assert error.failures == failures
    assert errors.ValueShapeError("none named").failures == ()


def test_attribute_failure_is_exported_from_the_package_root() -> None:
    assert tz_ps_models.AttributeFailure is errors.AttributeFailure


def test_curve_points_is_imported_from_values_and_not_from_the_package_root() -> None:
    assert values.CurvePoints is not None
    assert not hasattr(tz_ps_models, "CurvePoints")


def test_value_shape_error_is_exported_from_the_package_root() -> None:
    assert tz_ps_models.ValueShapeError is errors.ValueShapeError


def test_a_breakpoint_order_error_is_a_value_shape_error() -> None:
    # The HTTP problem mapping finds a ValueShapeError by class, so this keeps a breakpoint
    # refusal on 422 invalid-component-attributes.
    assert issubclass(errors.BreakpointOrderError, errors.ValueShapeError)


def test_a_breakpoint_written_twice_in_two_spellings_is_refused_by_name() -> None:
    with pytest.raises(errors.BreakpointOrderError, match="capital_cost"):
        values.validate_written_breakpoints("capital_cost", {"0": 0.0, "0.0": 9.0, "500": 4.0})


def test_a_breakpoint_that_is_not_a_number_is_refused_by_name() -> None:
    with pytest.raises(ValueError, match="capital_cost"):
        values.validate_written_breakpoints("capital_cost", {"zero": 0.0})


def test_distinct_breakpoints_are_accepted() -> None:
    values.validate_written_breakpoints("capital_cost", {"0": 0.0, 500: 4.0, 1.5: 2.0})
