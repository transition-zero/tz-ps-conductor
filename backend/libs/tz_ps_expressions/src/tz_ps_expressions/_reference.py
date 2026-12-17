from __future__ import annotations

import json
from collections.abc import Mapping
from importlib.resources import files
from typing import Any, TypedDict, cast

_GENERATED = "tz_ps_expressions._generated"


class RefusedExample(TypedDict):
    text: str
    message: str


class LanguageExamples(TypedDict):
    valid: list[str]
    refused: list[RefusedExample]


def read_grammar() -> str:
    return files(_GENERATED).joinpath("Expression.g4").read_text("utf-8")


def read_function_table() -> Mapping[str, Any]:
    text = files(_GENERATED).joinpath("functions.json").read_text("utf-8")
    return cast(Mapping[str, Any], json.loads(text))


def read_examples() -> dict[str, LanguageExamples]:
    """By the two things the language writes, ``constraints`` and ``derived``, from the
    cases every parser of the grammar is tested with."""
    cases = json.loads(files(_GENERATED).joinpath("cases.json").read_text("utf-8"))
    return {
        kind: {
            "valid": [case["text"] for case in cases[kind] if case.get("valid")],
            "refused": [
                {"text": case["text"], "message": case["refusal"]["message"]}
                for case in cases[kind]
                if "refusal" in case
            ],
        }
        for kind in ("constraints", "derived")
    }
