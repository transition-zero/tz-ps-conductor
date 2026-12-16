from __future__ import annotations

import json
import logging
import os
import re
from pathlib import Path
from uuid import uuid4

logger = logging.getLogger(__name__)

USAGE_ID_FILENAME = "usage-id.json"
USER_ID_PREFIX = "tz-ps-conductor-server"
MAX_RECORD_CHARACTERS = 4096
"""A record holds one short id, so a longer file is read as a record this cannot read, and
the id is written again. The bound also keeps a document of nested lists inside the JSON
parser's own recursion limit, which it raises RecursionError past."""
_USER_ID_PATTERN = re.compile(rf"{re.escape(USER_ID_PREFIX)}-[0-9a-f]{{32}}")


def read_usage_user_id(state_path: Path) -> str:
    """The ``user_id`` every usage event of this installation carries. It is written on
    the first read and kept, so a restart is not a second Userpilot user. It names an
    installation and no person: no name, no email address and no machine name. A record
    that cannot be written leaves an id this run alone sends under."""
    held = _find_user_id(state_path)
    if held is not None:
        return held
    user_id = _build_user_id()
    _write_user_id(state_path, user_id)
    # The record decides, so two starts that both find none still send under one id.
    return _find_user_id(state_path) or user_id


def _find_user_id(state_path: Path) -> str | None:
    try:
        with (state_path / USAGE_ID_FILENAME).open(encoding="utf-8") as reading:
            document = json.loads(reading.read(MAX_RECORD_CHARACTERS))
    except (OSError, ValueError):
        return None
    if not isinstance(document, dict):
        return None
    user_id = document.get("user_id")
    if not isinstance(user_id, str) or not _is_generated_user_id(user_id):
        return None
    return user_id


def _is_generated_user_id(user_id: str) -> bool:
    """A record a person edited could name that person, and the events would then carry
    the name to Userpilot, so only an id this module wrote is read back."""
    return _USER_ID_PATTERN.fullmatch(user_id) is not None


def _build_user_id() -> str:
    return f"{USER_ID_PREFIX}-{uuid4().hex}"


def _write_user_id(state_path: Path, user_id: str) -> None:
    """Replaces the record whole, so a reader never sees half of one. The root lock lets
    one process write here, so a fixed temporary name cannot collide."""
    record = state_path / USAGE_ID_FILENAME
    temporary = record.with_suffix(".tmp")
    try:
        state_path.mkdir(parents=True, exist_ok=True)
        temporary.write_text(json.dumps({"user_id": user_id}), encoding="utf-8")
        os.replace(temporary, record)
    except OSError:
        logger.warning("the record of the usage user id was not written")
