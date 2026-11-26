from __future__ import annotations

import importlib.metadata
from contextlib import ExitStack
from typing import Any

import pytest

from tests.support.api_client import build_client, get

_DISTRIBUTION = "tz-ps-conductor"


def _install_distribution_at(monkeypatch: pytest.MonkeyPatch, version: str | None) -> None:
    real = importlib.metadata.version

    def find_version(name: str) -> str:
        if name != _DISTRIBUTION:
            return real(name)
        if version is None:
            raise importlib.metadata.PackageNotFoundError(name)
        return version

    monkeypatch.setattr(importlib.metadata, "version", find_version)


def _read(url: str) -> Any:
    with ExitStack() as stack:
        response = get(build_client(stack), url)
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize(
    ("installed", "version", "channel"),
    [
        ("1.2.3", "1.2.3", "stable"),
        ("1.2.4.dev20261001", "1.2.4.dev20261001", "nightly"),
        (None, "0.0.0+dev", "dev"),
    ],
    ids=["release", "nightly", "source-checkout"],
)
def test_the_version_names_the_installed_distribution_and_its_channel(
    monkeypatch: pytest.MonkeyPatch,
    installed: str | None,
    version: str,
    channel: str,
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, installed)

    # Act
    body = _read("/api/version")

    # Assert
    assert (body["version"], body["channel"]) == (version, channel)


def test_the_api_description_carries_the_installed_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")

    # Act
    body = _read("/api/openapi.json")

    # Assert
    assert body["info"]["version"] == "1.2.3"
