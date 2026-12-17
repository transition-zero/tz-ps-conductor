from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_expressions import (
    parse_constraint,
    parse_derived_value,
    read_examples,
    read_function_table,
    read_grammar,
)
from tz_ps_models import ConstraintSyntaxError
from tz_ps_testing.paths import REPOSITORY

GRAMMAR = REPOSITORY / "contracts" / "grammar"


def test_the_grammar_read_is_the_contract_file() -> None:
    assert read_grammar() == (GRAMMAR / "Expression.g4").read_text("utf-8")


def test_the_function_table_holds_each_function_with_its_description() -> None:
    table = read_function_table()

    assert table["functions"]["sum"]["description"]


@pytest.mark.parametrize(
    ("kind", "parse"), [("constraints", parse_constraint), ("derived", parse_derived_value)]
)
def test_each_valid_example_parses_and_each_refused_one_gives_its_message(
    kind: str, parse: Callable[[str], object]
) -> None:
    examples = read_examples()[kind]

    for text in examples["valid"]:
        parse(text)
    for refused in examples["refused"]:
        with pytest.raises(ConstraintSyntaxError) as raised:
            parse(refused["text"])
        assert refused["message"] in str(raised.value)
    assert examples["valid"]
    assert examples["refused"]
