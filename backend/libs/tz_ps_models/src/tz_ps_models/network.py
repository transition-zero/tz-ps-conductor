from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Set
from typing import Any, NamedTuple

from pydantic import (
    BaseModel,
    ConfigDict,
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
from tz_ps_models.types import NamedModel


class NetworkKey(NamedTuple):
    """The identity key for a network record in the warehouse: (project, name).

    A NamedTuple so it is hashable, immutable, and unpackable, mirroring
    ``ComponentKey``.
    """

    project: str
    name: str


class NetworkModel(NamedModel):
    """A named collection of components, unique per (component_type, name)."""

    framework_name: str = Field(description="Name of the framework the network is built upon.")

    @field_validator("framework_name")
    @classmethod
    def _validate_framework(cls, framework: str) -> str:
        return NamedModel.normalise_name(framework, "framework name")

    project_name: str = Field(
        default="", description="Name of the project this network belongs to."
    )

    @field_validator("project_name")
    @classmethod
    def _validate_project(cls, project: str) -> str:
        if project.strip() != project:
            raise ValueError(f"project {project!r} has leading/trailing whitespace")
        return project

    @property
    def network_key(self) -> NetworkKey:
        """The identity the warehouse enforces uniqueness on."""
        return NetworkKey(project=self.project_name, name=self.name)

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

    def __eq__(self, other: object) -> bool:
        if isinstance(other, NetworkModel):
            if self.name != other.name:
                return False
            if self.project_name != other.project_name:
                return False
            if self.framework_name != other.framework_name:
                return False
            if self.timesteps != other.timesteps:
                return False
            if len(self._components) != len(other._components):
                return False
            for k, v in self._components.items():
                if k not in other._components or v != other._components[k]:
                    return False
            return True
        return False

    @model_validator(mode="wrap")
    @classmethod
    def _model_validator(cls, data: Any, handler: ValidatorFunctionWrapHandler) -> NetworkModel:
        from tz_ps_models.framework import get_framework_or_fallback

        if not isinstance(data, dict) or "components" not in data:
            result = handler(data)
            if not isinstance(result, NetworkModel):
                raise TypeError(f"result must be a NetworkModel, not {type(result)}")
            return result

        data = dict(data)
        raw_components = data.pop("components")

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

        return result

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

        self._components = new_components

    @field_serializer("components")
    def _serialize_components(self, data: tuple[ComponentModel, ...]) -> list[dict[str, Any]]:
        return [c.model_dump(exclude_none=True) for c in data]

    def get(self, key: ComponentKey) -> ComponentModel | None:
        """Gets a component by its component key."""
        return self._components.get(key)

    def add_or_replace(self, component: ComponentModel) -> ComponentModel | None:
        """Add or replace an existing component.

        If there was an existing component, it will be replaced with the
        new one. The old component (or None) will be returned."""
        key = component.component_key
        result = self._components.get(key)
        self._components[key] = component
        return result

    def remove_if_present(self, key: ComponentKey) -> ComponentModel | None:
        """Remove an attached component from the network if present.

        Returns None if the component is not present otherwise returns
        the removed component.
        """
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


class NetworkDiff(BaseModel):
    """Structural difference between an in-memory NetworkModel and a stored
    version of the same network_key."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    framework_name_changed: bool
    timesteps_changed: bool
    added_components: tuple[ComponentModel, ...]
    removed_components: tuple[ComponentModel, ...]
    changed_components: tuple[tuple[ComponentModel, ComponentModel], ...]
    """Each entry is (stored, incoming) for the same ComponentKey."""
