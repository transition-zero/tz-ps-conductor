"""The fields of ``POST .../values:query`` that a view's panel shares with it."""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

from tz_ps_models.grouped_values import MAXIMUM_EXPRESSIONS, Aggregate, FilterMatch, OverTime


class FilterConditionOperator(StrEnum):
    IN = "in"
    NOT_IN = "not in"
    GREATER = ">"
    GREATER_EQUAL = ">="
    LESS = "<"
    LESS_EQUAL = "<="
    EQUAL = "="
    NOT_EQUAL = "!="


class FilterCondition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: Annotated[str, Field(min_length=1)]
    operator: FilterConditionOperator
    values: list[str | None]


class ValueFilter(BaseModel):
    model_config = ConfigDict(extra="forbid")

    component_type: Annotated[str, Field(min_length=1)]
    match: FilterMatch = FilterMatch.ALL
    conditions: list[FilterCondition] = []


class TimeWindowBody(BaseModel):
    # The qualified name keeps the published component name; a title does not.
    __qualname__ = "TimeWindow"
    model_config = ConfigDict(extra="forbid")

    offset: Annotated[int, Field(ge=0)] = 0
    limit: Annotated[int, Field(ge=1)] | None = None
    bucket_starts: Annotated[list[Annotated[int, Field(ge=0)]], Field(min_length=1)] | None = None


class GroupLimitBody(BaseModel):
    __qualname__ = "GroupLimit"
    model_config = ConfigDict(extra="forbid")

    count: Annotated[int, Field(ge=1)]
    other: bool = False


class QueryBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expression: Annotated[str, Field(min_length=1)] = ""
    expressions: (
        Annotated[
            list[Annotated[str, Field(min_length=1)]],
            Field(min_length=2, max_length=MAXIMUM_EXPRESSIONS),
        ]
        | None
    ) = None
    group_by: Annotated[list[Annotated[str, Field(min_length=1)]], Field(max_length=3)] = []
    aggregate: Aggregate = Aggregate.SUM
    over_time: OverTime | None = None
    filter: ValueFilter | None = None
