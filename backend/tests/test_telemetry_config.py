from __future__ import annotations

import pytest
from pydantic import HttpUrl, ValidationError


def test_no_section_leaves_telemetry_off() -> None:
    from tz_ps_composer.telemetry import TelemetryConfig

    config = TelemetryConfig()

    assert config.enabled is False
    assert config.endpoint is None


def test_enabled_without_an_endpoint_is_refused() -> None:
    from tz_ps_composer.telemetry import TelemetryConfig

    with pytest.raises(ValidationError, match="endpoint"):
        TelemetryConfig(enabled=True)


def test_an_endpoint_that_is_not_a_url_is_refused() -> None:
    from tz_ps_composer.telemetry import TelemetryConfig

    with pytest.raises(ValidationError, match="not a url"):
        TelemetryConfig.model_validate({"endpoint": "not a url"})


def test_an_unknown_setting_is_refused() -> None:
    from tz_ps_composer.telemetry import TelemetryConfig

    with pytest.raises(ValidationError, match="endpiont"):
        TelemetryConfig.model_validate({"endpiont": "x"})


def test_an_endpoint_with_a_query_or_fragment_is_refused() -> None:
    from tz_ps_composer.telemetry import TelemetryConfig

    with pytest.raises(ValidationError, match="query string"):
        TelemetryConfig(enabled=True, endpoint=HttpUrl("http://localhost:4318/?tenant=a"))
    with pytest.raises(ValidationError, match="fragment"):
        TelemetryConfig(enabled=True, endpoint=HttpUrl("http://localhost:4318/#otlp"))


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
    from tz_ps_composer.telemetry import TelemetryConfig

    config = TelemetryConfig(enabled=True, endpoint=HttpUrl(endpoint))

    assert config.build_signal_url("traces") == f"http://localhost:4318{prefix}/v1/traces"
    assert config.build_signal_url("metrics") == f"http://localhost:4318{prefix}/v1/metrics"
    assert config.build_signal_url("logs") == f"http://localhost:4318{prefix}/v1/logs"
