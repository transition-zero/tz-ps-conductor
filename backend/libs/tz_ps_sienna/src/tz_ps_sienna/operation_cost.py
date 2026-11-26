"""An operation cost, held as canonical JSON, checked against its type's schema.

The schema is `power-openapi-models`' generated model, so the check is the one a reader of
the written document makes. An `association_id` inside a cost names a time series row and
is not checked here.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from functools import cache
from typing import Any, get_args

from power_openapi_models.operations import models as operations
from pydantic import BaseModel, ValidationError
from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.errors import Inconsistency

OPERATION_COST = "operation_cost"


def list_operation_cost_problems(model: NetworkModel) -> list[Inconsistency]:
    return [
        Inconsistency(component.component_type, component.name, OPERATION_COST, message)
        for component in model.components
        for message in _iterate_problems(component)
    ]


def _iterate_problems(component: ComponentModel) -> Iterator[str]:
    held = component.metadata.get(OPERATION_COST)
    costs = _list_cost_models(component.component_type)
    if not isinstance(held, str) or not costs:
        return
    try:
        parsed = json.loads(held)
    except ValueError as unreadable:
        yield f"is not JSON: {unreadable}"
        return
    cost_type = parsed.get("cost_type") if isinstance(parsed, dict) else None
    chosen = next((cost for cost in costs if _find_cost_type(cost) == cost_type), None)
    if chosen is None:
        allowed = ", ".join(str(_find_cost_type(cost)) for cost in costs)
        yield f"is not a valid operation cost: cost_type {cost_type!r} is none of {allowed}"
        return
    try:
        chosen.model_validate(parsed)
    except ValidationError as invalid:
        first = invalid.errors()[0]
        location = ".".join(str(part) for part in first["loc"])
        yield f"is not a valid {chosen.__name__}: {location} {first['msg']}"


@cache
def _list_cost_models(type_name: str) -> tuple[type[BaseModel], ...]:
    component = getattr(operations, type_name, None)
    if component is None or OPERATION_COST not in component.model_fields:
        return ()
    annotation: Any = component.model_fields[OPERATION_COST].annotation
    return tuple(
        member
        for member in get_args(annotation) or (annotation,)
        if isinstance(member, type) and issubclass(member, BaseModel)
    )


def _find_cost_type(cost: type[BaseModel]) -> object:
    return cost.model_fields["cost_type"].default
