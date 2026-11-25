from __future__ import annotations

import re
from collections.abc import Iterator
from typing import Final

_SEPARATOR: Final = "/"
_PASS_NUMBER: Final = re.compile(r"[1-9][0-9]*")


def build_pass_key(loop_key: str, pass_number: int) -> str:
    """The part that a pass puts in front of the id of each step in it, as ``raise-loop/2/``."""
    return f"{build_pass_row_key(loop_key, pass_number)}{_SEPARATOR}"


def build_pass_row_key(loop_key: str, pass_number: int) -> str:
    """The step key of the row of the pass itself, as ``raise-loop/2``."""
    return f"{loop_key}{_SEPARATOR}{pass_number}"


def build_call_key_prefix(call_key: str) -> str:
    """The part that a call puts in front of the id of each step of its function, as
    ``top-up-loop/1/top-up/``."""
    return f"{call_key}{_SEPARATOR}"


def build_step_key_in_pass(pass_key: str, step_id: str) -> str:
    return f"{pass_key}{step_id}"


def is_step_key_in_pass(step_key: str, pass_row_key: str) -> bool:
    """True for a step of the pass and the row of a loop in it, and False for anything inside
    that loop."""
    return step_key.rpartition(_SEPARATOR)[0] == pass_row_key


def find_pass_number(step_key: str, loop_key: str) -> int | None:
    prefix = f"{loop_key}{_SEPARATOR}"
    if not step_key.startswith(prefix):
        return None
    return int(step_key.removeprefix(prefix).split(_SEPARATOR, 1)[0])


def parse_step_key(step_key: str) -> list[str]:
    return step_key.split(_SEPARATOR)


def is_pass_number(part: str) -> bool:
    return _PASS_NUMBER.fullmatch(part) is not None


def iterate_keys_around(step_key: str) -> Iterator[str]:
    """The key of each row around the step and of the step itself, the outermost first, as
    ``years``, ``years/3`` and ``years/3/solve``."""
    parts = parse_step_key(step_key)
    return (_SEPARATOR.join(parts[:count]) for count in range(1, len(parts) + 1))
