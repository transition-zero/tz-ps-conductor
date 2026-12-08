"""Which build of HiGHS this machine has, so that every solver names it the same way."""

from __future__ import annotations

import importlib.metadata

HIGHS_LABEL = "HiGHS"
TZ_HIGHS_LABEL = "TZ-HiGHS"

_TZ_HIGHS_DISTRIBUTION = "tz-highspy"


def find_tz_highs_version() -> str | None:
    """TZ-HiGHS keeps upstream's import name and ``version()``, so only its distribution's
    metadata tells the two apart. The local part of the version is left out."""
    try:
        installed = importlib.metadata.version(_TZ_HIGHS_DISTRIBUTION)
    except importlib.metadata.PackageNotFoundError:
        return None
    return installed.partition("+")[0]


def build_highs_label() -> str:
    return TZ_HIGHS_LABEL if find_tz_highs_version() is not None else HIGHS_LABEL
