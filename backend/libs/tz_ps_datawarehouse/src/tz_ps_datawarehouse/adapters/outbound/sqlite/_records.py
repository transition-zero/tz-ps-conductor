"""Reading and writing the Pydantic models the SQLite adapters keep in JSON columns."""

from __future__ import annotations

import logging
from typing import TypeVar

from pydantic import BaseModel, ValidationError

logger = logging.getLogger(__name__)

ModelType = TypeVar("ModelType", bound=BaseModel)

_MAX_LOGGED_PROBLEMS = 5
_MAX_LOGGED_PROBLEM_CHARACTERS = 300


def serialize_model(model: BaseModel | None) -> str | None:
    return None if model is None else model.model_dump_json()


def parse_model_or_none(
    model_type: type[ModelType], raw: str | None, record: str
) -> ModelType | None:
    """A record written by a newer vocabulary must not fail every other row in a listing,
    so an unreadable one is logged and reported as absent."""
    if raw is None:
        return None
    try:
        return model_type.model_validate_json(raw)
    except ValidationError as invalid:
        # The stored text is not logged, and pydantic's own message quotes it.
        found = invalid.errors(include_input=False, include_url=False, include_context=False)
        problems = "; ".join(
            f"{'.'.join(map(str, problem['loc']))}: {problem['msg']}"
            for problem in found[:_MAX_LOGGED_PROBLEMS]
        )
        if len(problems) > _MAX_LOGGED_PROBLEM_CHARACTERS:
            problems = problems[:_MAX_LOGGED_PROBLEM_CHARACTERS] + "..."
        if len(found) > _MAX_LOGGED_PROBLEMS:
            problems += f"; and {len(found) - _MAX_LOGGED_PROBLEMS} more"
        logger.error("%s has an unreadable %s: %s", record, model_type.__name__, problems)
        return None
