from __future__ import annotations

from pydantic import ValidationError

_MAX_SHOWN_PROBLEMS = 5
_MAX_SHOWN_PROBLEM_CHARACTERS = 300


def build_validation_summary(invalid: ValidationError) -> str:
    """A pydantic refusal as one ``loc: msg`` item for each error, with no URL, no input
    and no type tag. The input is left out because the text can quote a whole file."""
    found = invalid.errors(include_input=False, include_url=False, include_context=False)
    problems = "; ".join(
        f"{'.'.join(map(str, problem['loc']))}: {problem['msg']}"
        for problem in found[:_MAX_SHOWN_PROBLEMS]
    )
    if len(problems) > _MAX_SHOWN_PROBLEM_CHARACTERS:
        problems = problems[:_MAX_SHOWN_PROBLEM_CHARACTERS] + "..."
    if len(found) > _MAX_SHOWN_PROBLEMS:
        problems += f"; and {len(found) - _MAX_SHOWN_PROBLEMS} more"
    return problems
