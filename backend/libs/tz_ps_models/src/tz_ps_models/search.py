"""What a search across networks and versions asks, and what it answers."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from tz_ps_models.network import NetworkKey
from tz_ps_models.version import VersionInfo


class Comparison(StrEnum):
    EQUAL = "equal"
    LESS = "less"
    LESS_OR_EQUAL = "less_or_equal"
    GREATER = "greater"
    GREATER_OR_EQUAL = "greater_or_equal"


@dataclass(frozen=True)
class ValueCondition:
    """One attribute's scalar or constant, compared with ``value``. A number compares
    with a number, a text with a text in byte order, and a boolean with a boolean; an
    entry of a component's ``unmapped`` never matches, and nor does a NaN, which means
    unset."""

    attribute: str
    comparison: Comparison
    value: float | str | bool
    component_type: str | None = None


@dataclass(frozen=True)
class VersionQuery:
    """A version matches a condition when one of its values matches it, and the query when
    it matches every condition; two conditions can match two different components."""

    conditions: tuple[ValueCondition, ...] = ()


class VersionMatch(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    key: NetworkKey
    version: VersionInfo
