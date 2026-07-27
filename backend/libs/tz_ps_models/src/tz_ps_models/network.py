from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Set
from typing import Any, cast

from pydantic import (
    Field,
    PrivateAttr,
    computed_field,
    field_serializer,
    field_validator,
    model_validator,
)
from pydantic_core.core_schema import ValidatorFunctionWrapHandler

from tz_ps_models.component import ComponentKey, ComponentModel, ComponentType
from tz_ps_models.framework import Framework
from tz_ps_models.parameter import (
    Parameter,
    ParameterKey,
    normalise_selectors,
    selectors_key_of,
)
from tz_ps_models.types import ExtendedFloat, NamedModel

_EXTENDED_FLOAT_SENTINELS = ("Infinity", "-Infinity", "NaN")


def _as_extended_float(value: object) -> ExtendedFloat | None:
    """Coerce a component's static attribute to an ExtendedFloat, or None.

    ``effective_value`` may be asked for any attribute, but only a numeric value
    (or one of the ExtendedFloat sentinel strings) is a value in force. Anything
    else — a string, a bool, ``component_type`` — is not, so it becomes
    ``None`` rather than leaking a non-numeric value past the return type.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str) and value in _EXTENDED_FLOAT_SENTINELS:
        return cast(ExtendedFloat, value)
    return None


class NetworkModel(NamedModel):
    """A named collection of components, unique per (component_type, name)."""

    framework_name: str = Field(description="Name of the framework the network is built upon.")

    @field_validator("framework_name")
    @classmethod
    def _validate_framework(cls, framework: str) -> str:
        return Framework.normalise_name(framework)

    @property
    def framework(self) -> Framework:
        """The Framework that the network is defined for"""
        from tz_ps_models.framework import Framework

        return Framework.get(self.framework_name)

    @framework.setter
    def framework(self, framework: Framework) -> None:
        """Sets the Framework that the network is defined for"""
        from tz_ps_models.framework import Framework

        if not isinstance(framework, Framework):
            raise TypeError(f"framework must be Framework, not {type(framework)}")
        self.framework_name = framework.name

    timesteps: tuple[str, ...] = Field(
        default=(),
        description="Ordered timestep labels the network's per-component series align to.",
    )
    """Ordered timesteps, stored as opaque strings. Source order is preserved
    (never sorted); each timestep is canonicalised to a string by type and must
    be unique after canonicalisation. See ``_canonicalise_timesteps``.

    Canonicalisation is by *representation*, not deep value: datetime-like labels
    must expose ``isoformat()`` (a pandas ``Timestamp`` does; a bare
    ``numpy.datetime64`` does not and would fall through to ``str()``), so the
    caller is responsible for handing a consistent representation. The PyPSA
    adapter satisfies this by passing a pandas ``DatetimeIndex`` of ``Timestamp``.
    Integer-valued numbers are normalised (``1`` and ``1.0`` both become ``"1"``)
    so a series built from either representation aligns."""

    @field_validator("timesteps", mode="before")
    @classmethod
    def _canonicalise_timesteps(cls, value: Any) -> tuple[str, ...]:
        """Convert a raw timestep sequence to unique, ordered strings.

        The input must be an *ordered* sequence of scalar timesteps: strings,
        byte blobs, mappings and sets are rejected (a mapping would silently drop
        its values, a set has no source order to preserve). Each timestep is
        canonicalised by ``_canonical_timestep``; uniqueness is validated *after*
        conversion, so ``1`` and ``"1"`` collide. Kept framework-neutral: no
        pandas/pypsa import.
        """
        if value is None:
            return ()
        if isinstance(value, (str, bytes, bytearray)):
            raise ValueError("timesteps must be a sequence, not a string")
        if isinstance(value, Mapping):
            raise ValueError("timesteps must be an ordered sequence, not a mapping")
        if isinstance(value, Set):
            raise ValueError("timesteps must be an ordered sequence, not a set")
        try:
            raw = list(value)
        except TypeError as exc:
            raise ValueError("timesteps must be an iterable") from exc

        timesteps = [cls._canonical_timestep(item) for item in raw]

        duplicates = sorted({s for s, count in Counter(timesteps).items() if count > 1})
        if duplicates:
            raise ValueError(f"timesteps are not unique after canonicalisation: {duplicates}")
        return tuple(timesteps)

    @staticmethod
    def _canonical_timestep(item: Any) -> str:
        """Canonicalise one timestep to its string value.

        A ``None`` timestep is rejected (never coerced to ``"None"``); a tuple is
        a MultiIndex timestep and is rejected; a string is kept verbatim; a
        datetime-like value (duck-typed on ``isoformat``) becomes its
        ``isoformat()``; an integer-valued number is normalised to its integer
        form (so ``1`` and ``1.0`` agree); any other scalar becomes ``str(item)``.

        Canonicalisation is by representation: framework-neutral (no numpy/pandas
        import), so two representations of the *same* datetime that differ in what
        they expose (e.g. a pandas ``Timestamp`` vs a bare ``numpy.datetime64``)
        can produce different strings. Callers pass a consistent representation;
        the PyPSA adapter does so by handing pandas ``Timestamp`` values.
        """
        if item is None:
            raise ValueError("a timestep must not be None")
        if isinstance(item, tuple):
            raise ValueError(
                "MultiIndex / structured timesteps are not supported; "
                "provide a flat sequence of timesteps"
            )
        if isinstance(item, str):
            return item
        isoformat = getattr(item, "isoformat", None)
        if callable(isoformat):
            try:
                converted = isoformat()
            except TypeError as exc:
                raise ValueError(
                    f"timestep {item!r} has an isoformat() that cannot be called without arguments"
                ) from exc
            if not isinstance(converted, str):
                raise ValueError(f"timestep {item!r} isoformat() did not return a string")
            return converted
        if hasattr(item, "__iter__"):
            # A scalar reaches str() with a stable representation; a structured
            # timestep (list, dict, set, array, bytes) would be stringified to an
            # unstable repr, so reject it rather than silently coerce.
            raise ValueError(
                f"timestep {item!r} is not a scalar; structured timesteps "
                "(lists, dicts, sets, arrays) are not supported"
            )
        # Normalise an integer-valued float so 1.0 and 1 canonicalise alike.
        # ``bool`` is an ``int`` subclass (not ``float``), so True/False are
        # unaffected and reach str() below.
        if isinstance(item, float) and item.is_integer():
            return str(int(item))
        return str(item)

    @field_serializer("timesteps")
    def _serialize_timesteps(self, data: tuple[str, ...]) -> list[str]:
        return list(data)

    _components: dict[ComponentKey, ComponentModel] = PrivateAttr(default_factory=dict)
    _parameters: dict[ParameterKey, Parameter] = PrivateAttr(default_factory=dict)

    def __eq__(self, other: object) -> bool:
        if isinstance(other, NetworkModel):
            if self.name != other.name:
                return False
            if self.framework_name != other.framework_name:
                return False
            if self.timesteps != other.timesteps:
                return False
            if self._parameters != other._parameters:
                return False
            if len(self._components) != len(other._components):
                return False
            for k, v in self._components.items():
                if k not in other._components or v != other._components[k]:
                    return False
            return True
        return False

    def __setattr__(self, name: str, value: Any) -> None:
        # Series are aligned to timestep *values*, not positions, so timesteps
        # cannot be cleared or changed while parameters exist; reassigning the
        # identical canonical tuple is an allowed no-op. Canonicalise once (the
        # raw value may be a one-shot iterable) and hand the tuple to pydantic.
        if name == "timesteps":
            canonical = self._canonicalise_timesteps(value)
            if getattr(self, "_parameters", None) and canonical != self.timesteps:
                raise ValueError(
                    "cannot change timesteps while parameters exist; remove them first "
                    "(reassigning the identical timesteps is allowed)"
                )
            value = canonical
        super().__setattr__(name, value)

    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Any:
        # model_copy(update=...) bypasses __setattr__ and does not validate the
        # update, so canonicalise the timesteps update to the declared tuple and
        # re-apply the guard (changing timesteps while parameters exist would
        # misalign the copied series to different timesteps).
        if update is not None and "timesteps" in update:
            canonical = self._canonicalise_timesteps(update["timesteps"])
            if getattr(self, "_parameters", None) and canonical != self.timesteps:
                raise ValueError(
                    "cannot change timesteps while parameters exist; remove them first "
                    "(reassigning the identical timesteps is allowed)"
                )
            update = {**update, "timesteps": canonical}
        return super().model_copy(update=update, deep=deep)

    @model_validator(mode="wrap")
    @classmethod
    def _model_validator(cls, data: Any, handler: ValidatorFunctionWrapHandler) -> NetworkModel:
        from tz_ps_models.framework import get_framework_or_fallback

        if not isinstance(data, dict) or ("components" not in data and "parameters" not in data):
            result = handler(data)
            if not isinstance(result, NetworkModel):
                raise TypeError(f"result must be a NetworkModel, not {type(result)}")
            return result

        data = dict(data)
        raw_components = data.pop("components", [])
        raw_parameters = data.pop("parameters", [])

        result = handler(data)
        if not isinstance(result, NetworkModel):
            raise TypeError(f"result must be a NetworkModel, not {type(result)}")

        ## Build the components using the framework's factory allowing for validation
        if not isinstance(raw_components, (list, tuple)):
            raise TypeError("components must be a list or tuple")

        fw = get_framework_or_fallback(result.framework_name)
        components: list[ComponentModel] = []
        for c in raw_components:
            if isinstance(c, ComponentModel):
                components.append(c)
            elif isinstance(c, dict):
                built = fw.make_component(c)
                if not isinstance(built, ComponentModel):
                    raise TypeError(
                        f"component factory must return ComponentModel, got {type(built)}"
                    )
                components.append(built)
            else:
                raise TypeError(f"components entries must be dict or ComponentModel, got {type(c)}")

        result.set_components(components)
        # Restore series through the validated accessor, in the documented order
        # (envelope -> components -> timesteps -> series), after components and
        # timesteps exist. Serialized data cannot bypass the store's invariants.
        result._restore_parameters(raw_parameters)

        return result

    def _restore_parameters(self, raw_parameters: Any) -> None:
        # A ValueError (not TypeError) so a malformed ``parameters`` field surfaces
        # as a ValidationError to a caller wrapping ``model_validate``.
        if not isinstance(raw_parameters, (list, tuple)):
            raise ValueError("parameters must be a list or tuple")
        seen: set[ParameterKey] = set()
        for raw in raw_parameters:
            parameter = raw if isinstance(raw, Parameter) else Parameter.model_validate(raw)
            if parameter.parameter_key in seen:
                raise ValueError(f"duplicate parameter key {parameter.parameter_key}")
            seen.add(parameter.parameter_key)
            # Restore trusts write-time capability validation; see set_parameter.
            self.set_parameter(parameter, check_capability=False)

    @computed_field  # type: ignore
    @property
    def components(self) -> tuple[ComponentModel, ...]:
        """All components in insertion order."""
        return tuple(self._components.values())

    def set_components(self, components: list[ComponentModel]) -> None:
        new_components: dict[ComponentKey, ComponentModel] = {
            c.component_key: c for c in components
        }

        if len(new_components) != len(components):
            ordered_keys = sorted([c.component_key for c in components])
            duplicates = [
                new_components[item] for item, count in Counter(ordered_keys).items() if count > 1
            ]

            error_prefix = "duplicate component" + (" " if len(duplicates) == 1 else "s: ")
            duplicates_str = ", ".join(
                [f"{c.name!r} of type {c.component_type!r}" for c in duplicates]
            )
            raise ValueError(error_prefix + duplicates_str)

        # Never orphan or invalidate an attached parameter: a dropped component
        # that still has series is rejected, and a retained-but-replaced component
        # has its parameters revalidated against the replacement's capability.
        for key, component in self._components.items():
            if not self._parameters:
                break
            if key not in new_components:
                self._reject_if_has_parameters(key, "drop")
            elif new_components[key] is not component:
                self._revalidate_parameters_for(key, new_components[key])

        self._components = new_components

    @field_serializer("components")
    def _serialize_components(self, data: tuple[ComponentModel, ...]) -> list[dict[str, Any]]:
        return [c.model_dump(exclude_none=True) for c in data]

    @computed_field  # type: ignore
    @property
    def parameters(self) -> tuple[Parameter, ...]:
        """All attached parameters (per-timestep series), in insertion order."""
        return tuple(self._parameters.values())

    @field_serializer("parameters")
    def _serialize_parameters(self, data: tuple[Parameter, ...]) -> list[dict[str, Any]]:
        return [parameter.model_dump() for parameter in data]

    def get(self, key: ComponentKey) -> ComponentModel | None:
        """Gets a component by its component key."""
        return self._components.get(key)

    def add_or_replace(self, component: ComponentModel) -> ComponentModel | None:
        """Add or replace an existing component.

        If there was an existing component, it will be replaced with the
        new one. The old component (or None) will be returned. Replacing a
        component revalidates its attached parameters against the replacement's
        capability and is rejected if any would become invalid."""
        key = component.component_key
        result = self._components.get(key)
        if result is not None:
            self._revalidate_parameters_for(key, component)
        self._components[key] = component
        return result

    def _reject_if_has_parameters(self, key: ComponentKey, action: str) -> None:
        if self.parameters_for(key):
            raise ValueError(
                f"cannot {action} component {key.name!r} of type {key.component_type!r} "
                "while it has attached parameters; remove them first"
            )

    def _revalidate_parameters_for(self, key: ComponentKey, component: ComponentModel) -> None:
        from tz_ps_models.framework import resolve_series_fields

        attached = self.parameters_for(key)
        if not attached:
            return
        capable = resolve_series_fields(component, self.framework_name)
        for parameter in attached:
            if parameter.attribute not in capable:
                raise ValueError(
                    f"cannot replace component {key.name!r}: its attached parameter for "
                    f"{parameter.attribute!r} is not series-capable on the replacement"
                )

    # -- parameters (per-timestep series) -----------------------------------

    def set_parameter(
        self, parameter: Parameter, *, check_capability: bool = True
    ) -> Parameter | None:
        """Attach a parameter, replacing any existing one under the same key.

        Revalidates length and capability first, then replaces: exactly one
        entry remains for the key and the displaced parameter (or None) is
        returned. Rejects a parameter whose component is unknown, whose
        attribute is not series-capable, or whose length does not match the
        timesteps — and rejects any parameter while there are no timesteps.

        ``check_capability`` is only lowered by ``_restore_parameters``:
        deserialisation reconstructs data that was already capability-checked
        when it was written, and the framework whose ``ComponentType`` carries
        that capability may not be registered in the reading process. Component
        existence, timesteps and length are always enforced.
        """
        from tz_ps_models.framework import resolve_series_fields

        component = self._components.get(
            ComponentKey(name=parameter.component_name, component_type=parameter.component_type)
        )
        if component is None:
            raise ValueError(
                f"no component {parameter.component_name!r} of type "
                f"{parameter.component_type!r} to attach a parameter to"
            )
        if not self.timesteps:
            raise ValueError("cannot set a parameter before the network has timesteps")
        if check_capability and parameter.attribute not in resolve_series_fields(
            component, self.framework_name
        ):
            raise ValueError(
                f"attribute {parameter.attribute!r} is not series-capable for component "
                f"type {parameter.component_type!r}"
            )
        if len(parameter.values) != len(self.timesteps):
            raise ValueError(
                f"parameter has {len(parameter.values)} values but the network has "
                f"{len(self.timesteps)} timesteps"
            )
        parameter_key = parameter.parameter_key
        displaced = self._parameters.get(parameter_key)
        self._parameters[parameter_key] = parameter
        return displaced

    def get_parameter(self, key: ParameterKey) -> Parameter | None:
        """The parameter stored under this key, or None."""
        return self._parameters.get(key)

    def parameters_for(self, key: ComponentKey) -> list[Parameter]:
        """All parameters attached to a component, in insertion order."""
        return [
            parameter
            for parameter in self._parameters.values()
            if parameter.component_name == key.name
            and parameter.component_type == key.component_type
        ]

    def remove_parameter(self, key: ParameterKey) -> Parameter | None:
        """Remove and return the parameter under this key, or None if absent."""
        return self._parameters.pop(key, None)

    def effective_value(
        self,
        key: ComponentKey,
        attribute: str,
        selectors: Mapping[str, str] | None = None,
    ) -> ExtendedFloat | tuple[ExtendedFloat, ...] | None:
        """The value in force for an attribute: series if present, else static.

        Returns the parameter's series when one is attached (``selectors=None``
        selecting the parameter with no selectors, the PyPSA case), else the
        component's static scalar, else ``None``. The registry default is not
        materialised — a missing static value stays ``None``.
        """
        selectors_key = selectors_key_of(normalise_selectors(selectors))
        parameter = self._parameters.get(
            ParameterKey(key.name, key.component_type, attribute, selectors_key)
        )
        if parameter is not None:
            return parameter.values
        if selectors_key:
            # A selectored query that missed: the no-selectors static scalar is
            # not the value in force, so do not fall back to it.
            return None
        component = self._components.get(key)
        if component is None:
            return None
        return _as_extended_float(getattr(component, attribute, None))

    def remove_if_present(self, key: ComponentKey) -> ComponentModel | None:
        """Remove an attached component from the network if present.

        Returns None if the component is not present otherwise returns
        the removed component. Rejected if the component has attached
        parameters — remove the series first.
        """
        self._reject_if_has_parameters(key, "remove")
        return self._components.pop(key, None)

    def of_type(self, component_type: str | ComponentType) -> list[ComponentModel]:
        """All components of one type, in insertion order.

        If a ComponentType is passed whose framework_name doesn't match this
        network's framework (tidied-name comparison), returns an empty list —
        it isn't a valid type for this network's framework.
        """
        if isinstance(component_type, ComponentType):
            if not Framework.component_type_matches_framework(component_type, self.framework_name):
                return []
            type_name = component_type.name
        elif isinstance(component_type, str):
            type_name = component_type
        else:
            raise TypeError(
                f"component_type must be str or ComponentType, not {type(component_type)}"
            )

        normalized_type = NamedModel.normalise_name(type_name, "component type")
        return [
            c
            for c in self._components.values()
            if NamedModel.normalise_name(c.component_type, "component type") == normalized_type
        ]
