from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any, ClassVar, Self

from pydantic import TypeAdapter, ValidationError, model_validator
from pydantic_core import PydanticCustomError
from tz_ps_models import ComponentModel


class MultiPortComponentModel(ComponentModel):
    """Base class for a component whose extra ports are names, not declared fields.

    PyPSA grows `bus2`, `efficiency2` and so on per network instance, so no field
    can be declared for them. A subclass therefore sets `extra="allow"` and this
    refuses whatever its declaration does not cover, raising pydantic's own
    `extra_forbidden` code so a genuine typo looks no different to a caller.
    `extra="forbid"` cannot do the job: it rejects before any model validator
    runs, so a validator would never get the chance to admit anything.

    A subclass must set both class variables below; the generated models get them
    from the registry's `port_expansion` block.
    """

    port_attribute_pattern: ClassVar[re.Pattern[str]]
    """Anchored, with a `family` group naming which family a matched name joins."""

    port_bases: ClassVar[Mapping[str, str]]
    """Family name to the declared field its members expand, e.g. `bus` to `bus1`."""

    _port_adapters: ClassVar[dict[tuple[type[Any], str], TypeAdapter[Any]]] = {}
    """Keyed by class as well as family: two subclasses can share a family name
    and resolve it to bases of different types."""

    @classmethod
    def _port_adapter(cls, family: str) -> TypeAdapter[Any]:
        # Built once per family: validate_assignment re-runs the check on every
        # write, and building a TypeAdapter compiles a core schema each time.
        key = (cls, family)
        if key not in cls._port_adapters:
            base = cls.model_fields[cls.port_bases[family]]
            cls._port_adapters[key] = TypeAdapter(base.annotation)
        return cls._port_adapters[key]

    @classmethod
    def series_capable(cls, name: str) -> bool:
        """A port attribute is series-capable exactly when its base is.

        PyPSA expands the coefficient into the dynamic attributes, so a
        time-varying efficiency2 is as valid as a time-varying efficiency - and
        no fixed set can name it, since the family is unbounded.
        """
        if super().series_capable(name):
            return True
        match = cls.port_attribute_pattern.match(name)
        return match is not None and super().series_capable(cls.port_bases[match.group("family")])

    def _check_port_attributes(self) -> None:
        extras = self.__pydantic_extra__
        if not extras:
            return
        admitted: dict[str, str] = {}
        stray: list[str] = []
        for name in extras:
            match = self.port_attribute_pattern.match(name)
            if match is None:
                stray.append(name)
            else:
                admitted[name] = match.group("family")
        if stray:
            self._refuse_stray(extras, stray)
        for name, family in admitted.items():
            self._coerce_to_base(extras, name, family)

    def _refuse_stray(self, extras: dict[str, Any], stray: list[str]) -> None:
        # validate_assignment re-runs this after the write, so a refused value is
        # already on the model. Left there it reaches the wire, and every later
        # assignment fails again on the same stale name.
        for name in stray:
            del extras[name]
        raise PydanticCustomError(
            "extra_forbidden",
            "Extra inputs are not permitted: {fields}",
            {"fields": ", ".join(sorted(stray))},
        )

    def _coerce_to_base(self, extras: dict[str, Any], name: str, family: str) -> None:
        try:
            extras[name] = self._port_adapter(family).validate_python(extras[name])
        except ValidationError as invalid:
            # A standalone adapter reports its own location, so without this the
            # caller is told the value is wrong and never which field.
            del extras[name]
            raise PydanticCustomError(
                "port_attribute_type",
                "{field} expands {base} and must match it: {reason}",
                {
                    "field": name,
                    "base": self.port_bases[family],
                    "reason": invalid.errors()[0]["msg"],
                },
            ) from None

    @model_validator(mode="after")
    def _only_declared_port_attributes(self) -> Self:
        """A matched attribute is coerced against the field it expands, so a port
        bus is a name and a port coefficient a number, as their bases are."""
        self._check_port_attributes()
        return self

    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Self:
        """Pydantic applies no validation to ``update``, and extras are allowed
        here, so an undeclared name would otherwise reach the wire and fail only
        when something later tried to load it back.
        """
        copied = super().model_copy(update=update, deep=deep)
        try:
            copied._check_port_attributes()
        except PydanticCustomError as refusal:
            # The check runs outside pydantic here, so it raises its own error
            # rather than a ValidationError. A caller catching ValidationError
            # for the same mistake made at construction would miss this one.
            raise ValidationError.from_exception_data(
                type(self).__name__, [{"type": refusal, "loc": (), "input": update}]
            ) from None
        return copied
