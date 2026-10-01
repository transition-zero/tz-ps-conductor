from __future__ import annotations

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
