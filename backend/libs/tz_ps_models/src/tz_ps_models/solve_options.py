"""What a framework's solve takes, so a run's ``solve_params`` can be checked before it is
stored and a client can offer each choice."""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Iterable, Iterator, Mapping
from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

from tz_ps_models.errors import InvalidSolveParamsError, SolveParamFailure

JsonScalar = str | int | float | bool


class SolveOptionType(StrEnum):
    BOOLEAN = "boolean"
    INTEGER = "integer"
    NUMBER = "number"
    STRING = "string"
    MAPPING = "mapping"
    """String keys, each holding a string, a number or a boolean: raw options passed on to
    the solver as given. Only the keys the option's ``allowed_keys`` lists are accepted."""


class SolveOptionCondition(BaseModel):
    """An option applies only while ``option`` holds one of ``values``, chosen or by
    default."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    option: str
    values: tuple[JsonScalar, ...]


class SolveOptionGroup(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    slug: str = Field(pattern=r"^[a-z][a-z0-9-]*$")
    """Named by the framework, so the set is open."""

    label: str


_OTHER_GROUP = SolveOptionGroup(slug="other", label="Other")


class SolveOption(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    label: str | None = None
    value_type: SolveOptionType
    default: JsonValue = None
    """What the solve uses when the option is not chosen; ``None`` leaves it to the
    solver."""

    description: str
    allowed_values: tuple[str, ...] | None = None
    """``None`` admits any value of ``value_type``."""

    minimum: float | None = None
    allowed_keys: tuple[str, ...] = ()
    """The keys a mapping accepts. Closed by default: a raw option reaches the solver
    unchecked, and some write files on the server."""

    applies_when: tuple[SolveOptionCondition, ...] = ()
    group: SolveOptionGroup = Field(
        default=_OTHER_GROUP,
        description="A framework plug-in that names no group lists the option under other",
    )
    writes_inputs: bool = False
    """Chosen, the solve changes inputs once it succeeds, and its version holds them beside
    its results. The solver records each such change under ``build_fix_applied_key``."""

    @model_validator(mode="after")
    def _validate_a_ticked_fix(self) -> SolveOption:
        if self.writes_inputs and self.value_type is not SolveOptionType.BOOLEAN:
            raise ValueError(f"{self.name!r}: only a boolean option writes inputs")
        return self


class SolveOptions(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    options: tuple[SolveOption, ...] = ()

    @property
    def revision(self) -> str:
        encoded = json.dumps(self.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
        return "sha256:" + hashlib.sha256(encoded.encode("utf-8")).hexdigest()

    def find_option(self, name: str) -> SolveOption | None:
        return next((option for option in self.options if option.name == name), None)

    def get_option(self, name: str) -> SolveOption:
        found = self.find_option(name)
        if found is None:
            raise KeyError(name)
        return found

    def build_with_allowed_values(
        self, name: str, offered: Iterable[str], description: str | None = None
    ) -> SolveOptions:
        """Narrows a choice to ``offered``, keeping the declared order; an open choice
        takes ``offered`` as it is. A ``description`` replaces the declared one. A default
        that ``offered`` leaves out is cleared."""
        option = self.get_option(name)
        offered = tuple(offered)
        allowed = (
            offered
            if option.allowed_values is None
            else tuple(value for value in option.allowed_values if value in offered)
        )
        kept_default = (
            option.default if option.default is None or option.default in allowed else None
        )
        narrowed = option.model_copy(
            update={
                "allowed_values": allowed,
                "description": description or option.description,
                "default": kept_default,
            }
        )
        return self.model_copy(
            update={
                "options": tuple(
                    narrowed if candidate.name == name else candidate for candidate in self.options
                )
            }
        )

    def build_merged_params(
        self, defaults: Mapping[str, JsonValue], chosen: Mapping[str, JsonValue]
    ) -> dict[str, JsonValue]:
        """``chosen`` over ``defaults``, a mapping key by key. A default is left out where
        its ``applies_when`` fails on the merged params, but a chosen value is kept, so that
        ``validate_params`` refuses it."""
        merged: dict[str, JsonValue] = {
            name: value for name, value in defaults.items() if value is not None
        }
        for name, value in chosen.items():
            if value is not None:
                merged[name] = self._build_merged_value(name, merged.get(name), value)
        applicable = {name for name in merged if self._is_applicable(name, merged)}
        return {
            name: value if name in applicable else chosen[name]
            for name, value in merged.items()
            if name in applicable or chosen.get(name) is not None
        }

    def validate_params(self, params: Mapping[str, JsonValue]) -> None:
        """A ``None`` value is the option left unchosen. Every failure is reported, in
        location order."""
        failures = sorted(self._iterate_failures(params), key=lambda failure: failure.param)
        if failures:
            raise InvalidSolveParamsError(failures)

    def _iterate_failures(self, params: Mapping[str, JsonValue]) -> Iterator[SolveParamFailure]:
        for name, value in params.items():
            if value is None:
                continue
            option = self.find_option(name)
            if option is None:
                yield SolveParamFailure(name, "is not a solve option of this framework")
                continue
            refused = list(_iterate_value_failures(option, value))
            yield from refused or self._iterate_condition_failures(option, value, params)

    def _iterate_condition_failures(
        self, option: SolveOption, value: JsonValue, params: Mapping[str, JsonValue]
    ) -> Iterator[SolveParamFailure]:
        """A mapping is refused under each of its keys, so an empty one chooses nothing
        and is never refused."""
        locations = (
            [f"{option.name}.{key}" for key in value]
            if isinstance(value, dict) and option.value_type is SolveOptionType.MAPPING
            else [option.name]
        )
        for condition in option.applies_when:
            held = self._find_effective_value(condition.option, params)
            if held not in condition.values:
                expected = " or ".join(repr(allowed) for allowed in condition.values)
                message = f"applies only when {condition.option} is {expected}"
                yield from (SolveParamFailure(location, message) for location in locations)

    def _build_merged_value(self, name: str, default: JsonValue, chosen: JsonValue) -> JsonValue:
        option = self.find_option(name)
        is_mapping = option is not None and option.value_type is SolveOptionType.MAPPING
        if is_mapping and isinstance(default, dict) and isinstance(chosen, dict):
            return {**default, **chosen}
        return chosen

    def _is_applicable(self, name: str, params: Mapping[str, JsonValue]) -> bool:
        option = self.find_option(name)
        conditions = () if option is None else option.applies_when
        return all(
            self._find_effective_value(condition.option, params) in condition.values
            for condition in conditions
        )

    def _find_effective_value(self, name: str, params: Mapping[str, JsonValue]) -> JsonValue:
        chosen = params.get(name)
        if chosen is not None:
            return chosen
        option = self.find_option(name)
        return None if option is None else option.default


def _iterate_value_failures(option: SolveOption, value: JsonValue) -> Iterator[SolveParamFailure]:
    if option.value_type is SolveOptionType.MAPPING:
        yield from _iterate_mapping_failures(option, value)
        return
    message = _find_type_failure(option.value_type, value)
    if message is None:
        message = _find_range_failure(option, value)
    if message is not None:
        yield SolveParamFailure(option.name, message)


def _find_type_failure(value_type: SolveOptionType, value: JsonValue) -> str | None:
    # bool is an int in Python, so it is ruled out before either number check.
    is_number = isinstance(value, int | float) and not isinstance(value, bool)
    matches = {
        SolveOptionType.BOOLEAN: isinstance(value, bool),
        SolveOptionType.INTEGER: is_number and isinstance(value, int),
        SolveOptionType.NUMBER: is_number and _is_finite(value),  # type: ignore[arg-type]
        SolveOptionType.STRING: isinstance(value, str),
    }
    return None if matches[value_type] else f"must be a {_NOUN_BY_TYPE[value_type]}"


def _is_finite(value: float) -> bool:
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


_NOUN_BY_TYPE = {
    SolveOptionType.BOOLEAN: "boolean",
    SolveOptionType.INTEGER: "whole number",
    SolveOptionType.NUMBER: "finite number",
    SolveOptionType.STRING: "string",
}


def _find_range_failure(option: SolveOption, value: JsonValue) -> str | None:
    if option.allowed_values is not None and value not in option.allowed_values:
        offered = ", ".join(option.allowed_values) or "nothing on this machine"
        return f"must be one of: {offered}"
    if (
        option.minimum is not None
        and isinstance(value, int | float)
        and not isinstance(value, bool)
        and value < option.minimum
    ):
        return f"must be at least {option.minimum:g}"
    return None


def _iterate_mapping_failures(option: SolveOption, value: JsonValue) -> Iterator[SolveParamFailure]:
    if not isinstance(value, dict):
        yield SolveParamFailure(option.name, "must be an object of option names to values")
        return
    for key, held in value.items():
        location = f"{option.name}.{key}"
        if key not in option.allowed_keys:
            yield SolveParamFailure(location, "is not an option this solve accepts")
        elif not isinstance(held, JsonScalar):
            yield SolveParamFailure(location, "must be a string, a number or a boolean")
