import httpx
import pytest

from tests.acceptance.drivers.http.network import HttpNetworkDriver
from tests.acceptance.drivers.interfaces import ExpressionProblem

_MESSAGE = "unknown name 'x'"


def _make_refused_driver() -> HttpNetworkDriver:
    driver = HttpNetworkDriver("http://127.0.0.1:1")
    driver._sent_constraints = ["cap"]
    driver._refusal = httpx.Response(
        httpx.codes.UNPROCESSABLE_ENTITY,
        json={
            "type": "/problems/invalid-constraints",
            "errors": [
                {
                    "location": "body.constraints.0.expression",
                    "message": _MESSAGE,
                    "position": 0,
                    "end": 1,
                }
            ],
        },
    )
    return driver


def test_a_constraint_refusal_matches_an_expected_error() -> None:
    # Arrange
    driver = _make_refused_driver()
    # Act
    driver.confirm_constraint_refused("cap", ExpressionProblem("error", _MESSAGE, 0, 1))


def test_a_constraint_refusal_never_matches_an_expected_warning() -> None:
    # Arrange
    driver = _make_refused_driver()
    # Act and Assert
    with pytest.raises(AssertionError, match="lists errors only"):
        driver.confirm_constraint_refused("cap", ExpressionProblem("warning", _MESSAGE, 0, 1))
