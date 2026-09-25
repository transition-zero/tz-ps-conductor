from __future__ import annotations

import pytest
from pydantic import HttpUrl, ValidationError

from tests.support.telemetry_endpoints import (
    ENDPOINT_WITH_CREDENTIALS,
    MALFORMED_ENDPOINT_WITH_CREDENTIALS,
)
from tz_ps_composer.telemetry import TelemetryConfig


def test_no_section_leaves_telemetry_off() -> None:
    config = TelemetryConfig()

    assert config.enabled is False
    assert config.endpoint is None


def test_enabled_without_an_endpoint_is_refused() -> None:
    with pytest.raises(ValidationError, match="endpoint"):
        TelemetryConfig(enabled=True)


def test_an_endpoint_that_is_not_a_url_is_refused() -> None:
    with pytest.raises(ValidationError, match="not a url"):
        TelemetryConfig.model_validate({"endpoint": "not a url"})


def test_an_unknown_setting_is_refused() -> None:
    with pytest.raises(ValidationError, match="endpiont"):
        TelemetryConfig.model_validate({"endpiont": "x"})


def test_an_endpoint_with_a_query_or_fragment_is_refused() -> None:
    with pytest.raises(ValidationError, match="query string"):
        TelemetryConfig(enabled=True, endpoint=HttpUrl("http://localhost:4318/?tenant=a"))
    with pytest.raises(ValidationError, match="fragment"):
        TelemetryConfig(enabled=True, endpoint=HttpUrl("http://localhost:4318/#otlp"))


def test_credentials_in_the_endpoint_are_refused_without_repeating_the_password() -> None:
    with pytest.raises(ValidationError, match="credentials") as excinfo:
        TelemetryConfig.model_validate({"enabled": True, "endpoint": ENDPOINT_WITH_CREDENTIALS})

    assert "secret" not in str(excinfo.value)


@pytest.mark.parametrize(
    ("endpoint", "prefix"),
    [
        ("http://localhost:4318", ""),
        ("http://localhost:4318/", ""),
        ("http://localhost:4318/tenant/otlp", "/tenant/otlp"),
        ("http://localhost:4318/tenant/otlp/", "/tenant/otlp"),
    ],
)
def test_signal_urls_keep_the_path_prefix_and_drop_trailing_slashes(
    endpoint: str, prefix: str
) -> None:
    config = TelemetryConfig(enabled=True, endpoint=HttpUrl(endpoint))

    assert config.build_signal_url("traces") == f"http://localhost:4318{prefix}/v1/traces"
    assert config.build_signal_url("metrics") == f"http://localhost:4318{prefix}/v1/metrics"
    assert config.build_signal_url("logs") == f"http://localhost:4318{prefix}/v1/logs"


def test_a_malformed_endpoint_with_credentials_is_refused_without_repeating_it() -> None:
    with pytest.raises(ValidationError, match="not an HTTP URL") as excinfo:
        TelemetryConfig.model_validate(
            {"enabled": True, "endpoint": MALFORMED_ENDPOINT_WITH_CREDENTIALS}
        )

    assert "secret" not in str(excinfo.value)


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://localhost:4318/?api_key=SECRET",
        "http://localhost:4318/#SECRET",
        "not a url?token=SECRET",
    ],
)
def test_a_refused_endpoint_is_not_repeated_in_the_error(endpoint: str) -> None:
    with pytest.raises(ValidationError) as excinfo:
        TelemetryConfig.model_validate({"enabled": True, "endpoint": endpoint})

    assert "SECRET" not in str(excinfo.value)
