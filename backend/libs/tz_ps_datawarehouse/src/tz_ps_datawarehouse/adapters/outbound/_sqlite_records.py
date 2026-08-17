"""Reading and writing the Pydantic models the SQLite adapters keep in JSON columns."""

from __future__ import annotations

import logging
from typing import TypeVar

from pydantic import BaseModel, ValidationError

logger = logging.getLogger(__name__)

ModelType = TypeVar("ModelType", bound=BaseModel)


def dump_model(model: BaseModel | None) -> str | None:
    return None if model is None else model.model_dump_json()


def load_model(model_type: type[ModelType], raw: str | None, record: str) -> ModelType | None:
    """A record written by a newer vocabulary must not fail every other row in a listing,
    so an unreadable one is logged and reported as absent."""
    if raw is None:
        return None
    try:
        return model_type.model_validate_json(raw)
    except ValidationError:
        logger.error("%s has an unreadable %s: %s", record, model_type.__name__, raw)
        return None
