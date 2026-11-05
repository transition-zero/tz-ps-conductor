from __future__ import annotations

import json
from collections.abc import Mapping
from functools import cache
from importlib.resources import files
from typing import Any, cast

END_TOKEN = "EOF"


@cache
def _load_table() -> Mapping[str, Any]:
    text = files("tz_ps_expressions._generated").joinpath("messages.json").read_text("utf-8")
    return cast(Mapping[str, Any], json.loads(text))


def build_refusal_message(key: str, **values: str) -> str:
    return _build_text(_load_table()["refusals"][key], values)


def build_check_message(key: str, **values: str) -> str:
    return _build_text(_load_table()["checks"][key], values)


def list_functions(group: str) -> frozenset[str]:
    """``group`` is a key of the table's ``functions``: ``collapsing``, ``inputs_only``,
    ``elementwise`` or ``results``."""
    return frozenset(_load_table()["functions"][group])


def build_syntax_message(
    expected: frozenset[str], previous: str | None, found: str | None, mode: str
) -> str:
    """``expected`` and ``previous`` are token names as the grammar spells them, the end of
    the text as ``END_TOKEN``; ``found`` is the text of the token refused, None at the end.
    ``mode`` is ``constraint`` or ``derived``. The first entry of the table whose every
    condition holds names what was expected."""
    syntax = _load_table()["syntax"]
    entry = next(
        entry for entry in syntax["expected"] if _is_match(entry, expected, previous, mode)
    )
    found_text = syntax["end"] if found is None else _build_text(syntax["found"], {"text": found})
    return _build_text(syntax["message"], {"expected": entry["text"], "found": found_text})


def _is_match(
    entry: Mapping[str, Any], expected: frozenset[str], previous: str | None, mode: str
) -> bool:
    return (
        entry.get("mode", mode) == mode
        and ("includes" not in entry or set(entry["includes"]) <= expected)
        and ("tokens" not in entry or frozenset(entry["tokens"]) == expected)
        and ("after" not in entry or entry["after"] == previous)
    )


def _build_text(template: str, values: Mapping[str, str]) -> str:
    for key, value in values.items():
        template = template.replace(f"{{{key}}}", value)
    return template
