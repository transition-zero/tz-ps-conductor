from __future__ import annotations

import importlib.metadata
import re
from dataclasses import dataclass
from enum import StrEnum

DISTRIBUTION = "tz-ps-conductor"
SOURCE_CHECKOUT_VERSION = "0.0.0+dev"

_STABLE = re.compile(r"\d+\.\d+\.\d+")
_NIGHTLY = re.compile(r"\d+\.\d+\.\d+\.dev\d{8}")


class ReleaseChannel(StrEnum):
    """A client matches on the value, so a member's value never changes."""

    STABLE = "stable"
    NIGHTLY = "nightly"
    DEV = "dev"


@dataclass(frozen=True)
class Release:
    version: str
    channel: ReleaseChannel


def get_release() -> Release:
    """Reads the wheel's own metadata, which `make release VERSION=` stamps. A source
    checkout has no such distribution, so it is a dev build rather than any release."""
    try:
        version = importlib.metadata.version(DISTRIBUTION)
    except importlib.metadata.PackageNotFoundError:
        return Release(SOURCE_CHECKOUT_VERSION, ReleaseChannel.DEV)
    return Release(version, _channel_of(version))


def _channel_of(version: str) -> ReleaseChannel:
    if _STABLE.fullmatch(version):
        return ReleaseChannel.STABLE
    if _NIGHTLY.fullmatch(version):
        return ReleaseChannel.NIGHTLY
    return ReleaseChannel.DEV
