from __future__ import annotations

import json
import logging
import os
from pathlib import Path

from tz_ps_datawarehouse import StorageConfig

from tz_ps_conductor import get_config

logger = logging.getLogger(__name__)

SERVED_URL_FILENAME = "served-url.json"


def build_state_path(root: Path | None = None) -> Path:
    """The config's storage root when ``root`` is None."""
    config = get_config(StorageConfig)
    if root is not None:
        config = config.model_copy(update={"root_path": str(root.expanduser().resolve())})
    return config.state_path


def write_served_url(state_path: Path, url: str) -> None:
    """Replaces the record whole, so a reader never sees half of one. The root lock lets
    one process write here, so a fixed temporary name cannot collide."""
    state_path.mkdir(parents=True, exist_ok=True)
    record = state_path / SERVED_URL_FILENAME
    temporary = record.with_suffix(".tmp")
    temporary.write_text(json.dumps({"url": url, "pid": os.getpid()}), encoding="utf-8")
    os.replace(temporary, record)


def discard_served_url(state_path: Path) -> None:
    record = state_path / SERVED_URL_FILENAME
    try:
        record.unlink(missing_ok=True)
    except OSError as exc:
        logger.warning("the record of the served URL, %s, was not removed: %s", record, exc)


def find_served_url(state_path: Path) -> str | None:
    """None when no record is there, when it cannot be read, or when the process that
    wrote it has ended, as one killed without its shutdown has."""
    try:
        document = json.loads((state_path / SERVED_URL_FILENAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(document, dict):
        return None
    url, pid = document.get("url"), document.get("pid")
    # pid 0 would signal this process's own group, and so always read as running.
    if not isinstance(url, str) or type(pid) is not int or pid <= 0 or not _is_running(pid):
        return None
    return url


def _is_running(pid: int) -> bool:
    # On Windows os.kill with signal 0 ends the process, so the record is trusted there.
    if os.name == "nt":
        return True
    try:
        os.kill(pid, 0)
    # A pid too large for the platform's pid type names no process.
    except (ProcessLookupError, OverflowError):
        return False
    except PermissionError:
        return True
    return True
