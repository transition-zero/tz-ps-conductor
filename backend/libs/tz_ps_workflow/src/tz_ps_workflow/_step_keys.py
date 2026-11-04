from __future__ import annotations


def build_pass_key(loop_key: str, pass_number: int) -> str:
    """The part that a pass puts in front of the id of each step in it, as ``raise-loop/2/``."""
    return f"{loop_key}/{pass_number}/"


def find_pass_number(step_key: str, loop_key: str) -> int | None:
    prefix = f"{loop_key}/"
    if not step_key.startswith(prefix):
        return None
    return int(step_key.removeprefix(prefix).split("/", 1)[0])
