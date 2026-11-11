"""The keys that left ``storage`` for ``storage.warehouse_settings``. Until
``RETIRED_KEYS_READ_UNTIL`` the kind that owns one moves it; issue #1850 then refuses each
again."""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from tz_ps_datawarehouse.backends import discover_backends, list_backends

if TYPE_CHECKING:
    from tz_ps_datawarehouse.backends import WarehouseBackend

logger = logging.getLogger(__name__)

RETIRED_KEYS_READ_UNTIL = "2027-02-11"


def normalise_retired_keys(raw: dict[str, Any], kind: str) -> dict[str, Any]:
    """A null value set nothing, so it is dropped, and a key already in its new place wins."""
    retired = _build_retired_keys()
    present = sorted(retired.keys() & raw.keys())
    owned = _find_owned_keys(kind)
    if not present or owned is None or not isinstance(raw.get("warehouse_settings", {}), dict):
        return raw
    _validate_owned([key for key in present if raw[key] is not None and key not in owned], retired)
    return _build_moved(raw, present, owned)


def _build_retired_keys() -> dict[str, str]:
    return {
        old: new for backend in list_backends() for old, new in _read_retired_keys(backend).items()
    }


def _find_owned_keys(kind: str) -> Mapping[str, str] | None:
    """None for a kind no backend declares, which the kind's own validator reports."""
    backend = discover_backends().backends.get(kind)
    return None if backend is None else _read_retired_keys(backend)


def _read_retired_keys(backend: WarehouseBackend) -> Mapping[str, str]:
    # A backend written before retired_keys existed declares none, and must not stop every config.
    return getattr(backend, "retired_keys", {})


def _validate_owned(unowned: list[str], retired: Mapping[str, str]) -> None:
    if unowned:
        raise ValueError(
            "; ".join(
                f"storage.{old} moved to storage.warehouse_settings.{retired[old]}"
                for old in unowned
            )
        )


def _build_moved(
    raw: dict[str, Any], present: list[str], owned: Mapping[str, str]
) -> dict[str, Any]:
    moved = {key: value for key, value in raw.items() if key not in present}
    kept = [old for old in present if raw[old] is not None]
    for old in kept:
        _log_move(old, owned[old])
    if kept:
        settings = {owned[old]: raw[old] for old in kept}
        moved["warehouse_settings"] = settings | raw.get("warehouse_settings", {})
    return moved


def _log_move(old: str, new: str) -> None:
    logger.warning(
        "storage.%s moved to storage.warehouse_settings.%s; the old place is read until %s",
        old,
        new,
        RETIRED_KEYS_READ_UNTIL,
    )
