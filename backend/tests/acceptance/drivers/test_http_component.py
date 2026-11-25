from typing import Any

import httpx
import pytest

from tests.acceptance.drivers.http.component import HttpComponentDriver

_PROBLEM_JSON = "application/problem+json"


def _build_driver_answering_the_rename(
    status: int, problem: dict[str, Any] | None
) -> HttpComponentDriver:
    driver = HttpComponentDriver("http://127.0.0.1:1/")
    driver._url_tokens = {"PyPSA": {"Bus": "buses"}}

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        request = httpx.Request(method, f"http://127.0.0.1:1/api{path}")
        if path.endswith("/components:batch") and problem is None:
            return httpx.Response(status, text="Service Unavailable", request=request)
        if path.endswith("/components:batch"):
            return httpx.Response(
                status, json=problem, headers={"content-type": _PROBLEM_JSON}, request=request
            )
        if path.endswith("/versions"):
            return httpx.Response(httpx.codes.OK, json={"items": []}, request=request)
        return httpx.Response(httpx.codes.OK, json={"framework": "PyPSA"}, request=request)

    driver._send = send  # type: ignore[method-assign]
    return driver


def test_a_rename_answered_409_component_exists_is_kept_as_the_refusal() -> None:
    # Arrange
    driver = _build_driver_answering_the_rename(
        httpx.codes.CONFLICT, {"type": "/problems/component-exists"}
    )

    # Act
    driver.rename("acme", "baseline", "Bus", "zone_1", "zone_2")

    # Assert
    driver.confirm_refused("taken")


def test_a_rename_answered_409_version_conflict_fails_at_the_rename() -> None:
    # Arrange
    driver = _build_driver_answering_the_rename(
        httpx.codes.CONFLICT, {"type": "/problems/version-conflict"}
    )

    # Act
    with pytest.raises(AssertionError) as failed:
        driver.rename("acme", "baseline", "Bus", "zone_1", "north")

    # Assert
    assert "/problems/version-conflict" in str(failed.value)


def test_a_rename_answered_with_a_body_that_is_not_json_fails_naming_the_status() -> None:
    # Arrange
    driver = _build_driver_answering_the_rename(httpx.codes.SERVICE_UNAVAILABLE, None)

    # Act
    with pytest.raises(AssertionError) as failed:
        driver.rename("acme", "baseline", "Bus", "zone_1", "north")

    # Assert
    assert "to answer 200, found 503: Service Unavailable" in str(failed.value)
