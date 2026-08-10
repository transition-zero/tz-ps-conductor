from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Set
from typing import Any, NamedTuple, overload

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PrivateAttr,
    computed_field,
    field_serializer,
    field_validator,
    model_serializer,
    model_validator,
)
from pydantic_core.core_schema import (
    SerializerFunctionWrapHandler,
    ValidatorFunctionWrapHandler,
)

from tz_ps_models.component import (
    ComponentKey,
    ComponentModel,
    ComponentModelType,
    ComponentType,
    component_type_name,
)
from tz_ps_models.errors import SeriesLengthError
from tz_ps_models.framework import Framework
from tz_ps_models.parameter import Parameter, ValueKind
from tz_ps_models.types import ExtendedFloat, NamedModel


class NetworkKey(NamedTuple):
    """The identity key for a network record in the warehouse: (project, name).

    A NamedTuple so it is hashable, immutable, and unpackable, mirroring
    ``ComponentKey``.
    """

    project: str
    name: str


class NetworkModel(NamedModel):
    """A named collection of components, unique per (component_type, name).

    The network owns the components and the shared ``timesteps`` axis. A
    per-timestep series is owned by the component it belongs to and is set there
    (``component.set_parameter`` or ``component.attribute = [...]``); the network
    only projects those series into the wire ``parameters`` list and offers
    read-only views (``parameters_for``, ``effective_value``). A series must have
    one value per timestep. A component cannot check that - it does not know the
    timesteps - so the check runs when the network is validated, not when a series
    is assigned.
    """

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
            # Components carry their own parameters, so comparing components
            # covers parameter equality.
            for k, v in self._components.items():
                if k not in other._components or v != other._components[k]:
                    return False
            return True
        return False

    def __setattr__(self, name: str, value: Any) -> None:
        # Canonicalise once (the raw value may be a one-shot iterable) and hand
        # the tuple to pydantic. Changing the timesteps while series are attached
        # can misalign them; that is caught when the network is next validated,
        # deliberately not here, so a caller can build a network in any order.
        if name == "timesteps":
            value = self._canonicalise_timesteps(value)
        super().__setattr__(name, value)

    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Any:
        # model_copy(update=...) bypasses __setattr__ and does not validate the
        # update, so canonicalise the timesteps update to the declared tuple.
        if update is not None and "timesteps" in update:
            update = {**update, "timesteps": self._canonicalise_timesteps(update["timesteps"])}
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
        # Restore series last, once the components they attach to exist, routing
        # each onto its owning component.
        result._restore_parameters(raw_parameters)
        # Only now are both halves of the comparison in hand: the timesteps, and
        # every parameter routed onto its owning component.
        result._validate_value_counts()

        return result

    def _validate_value_counts(self) -> None:
        """Raise if any attached parameter holds the wrong number of values.

        How many is right depends on the parameter's kind: a constant holds one,
        a series holds one per timestep. A series in a network with no timesteps
        is not checked - the timeline is not set yet, so there is nothing to
        align to - but a constant is checked either way, because one does not
        depend on a timeline.
        """
        mismatches = [
            self._describe_mismatch(key, parameter)
            for key, component in self._components.items()
            for parameter in component.parameters
            if not self._holds_the_right_number(parameter)
        ]
        if mismatches:
            raise SeriesLengthError(
                f"{len(mismatches)} of this network's parameters hold the wrong number of "
                f"values (it has {len(self.timesteps)} timesteps):\n" + "\n".join(mismatches)
            )

    def _holds_the_right_number(self, parameter: Parameter) -> bool:
        if parameter.value_kind is ValueKind.CONSTANT:
            return len(parameter.values) == 1
        if not self.timesteps:
            return True
        return len(parameter.values) == len(self.timesteps)

    @staticmethod
    def _describe_mismatch(key: ComponentKey, parameter: Parameter) -> str:
        """One line naming a parameter and how many values it holds.

        Every mismatch is reported, not just the first, so a bulk import gives
        one readable list rather than one failure per run. The coordinates are
        included where there are any, because several parameters can share an
        attribute and only the coordinates tell them apart.
        """
        coordinates = f" {parameter.coordinates_key}" if parameter.coordinates else ""
        return (
            f"  {key.component_type} {key.name!r} {parameter.attribute}{coordinates}: "
            f"{len(parameter.values)} values"
        )

    def _restore_parameters(self, raw_parameters: Any) -> None:
        # A ValueError (not TypeError) so a malformed ``parameters`` field surfaces
        # as a ValidationError to a caller wrapping ``model_validate``.
        if not isinstance(raw_parameters, (list, tuple)):
            raise ValueError("parameters must be a list or tuple")
        identity_keys = ("component_type", "component_name")
        for raw in raw_parameters:
            if not isinstance(raw, dict):
                raise ValueError(
                    "each serialized parameter must be a mapping carrying its "
                    "component_type and component_name"
                )
            try:
                component_key = ComponentKey(
                    name=raw["component_name"], component_type=raw["component_type"]
                )
            except KeyError as exc:
                # A ValueError so a malformed entry surfaces as a ValidationError,
                # not a raw KeyError, to a caller wrapping model_validate.
                raise ValueError(
                    f"serialized parameter is missing {exc.args[0]!r}; each entry must "
                    "carry its component_type and component_name"
                ) from exc
            component = self._components.get(component_key)
            if component is None:
                raise ValueError(
                    f"no component {component_key.name!r} of type "
                    f"{component_key.component_type!r} to attach a parameter to"
                )
            # The network owns only the identity; strip it and let the component
            # rebuild the parameter from the rest. Duplicate detection, capability
            # trust and (deferred) length live on the component's attach_from_wire.
            body = {k: v for k, v in raw.items() if k not in identity_keys}
            component.attach_from_wire(body)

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

        # Parameters ride on their component: dropping a component takes its
        # parameters with it, and replacing a component (same key, different
        # object) replaces its parameters with the replacement's own. Orphaning
        # is structurally impossible.
        self._components = new_components

    @field_serializer("components")
    def _serialize_components(self, data: tuple[ComponentModel, ...]) -> list[dict[str, Any]]:
        # Each component serializes its own body (series excluded); the network
        # only collects them.
        return [c.wire_body() for c in data]

    @property
    def parameters(self) -> tuple[Parameter, ...]:
        """Every attached parameter, assembled across components (a read view).

        Deterministic order: component insertion order, then each component's own
        attribute order. The parameters carry no component identity; the wire form
        adds that (see ``_serialize_model``)."""
        return tuple(
            parameter
            for component in self._components.values()
            for parameter in component.parameters
        )

    @model_serializer(mode="wrap")
    def _serialize_model(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        # ``parameters`` is a plain read view, not a serialized field, so the wire
        # list is assembled here, once per dump, each entry led by its owning
        # component_type / component_name. Doing it here rather than via a computed
        # field plus a field serializer avoids building every component's
        # parameters twice on each dump.
        data: dict[str, Any] = handler(self)
        data["parameters"] = [
            {"component_type": key.component_type, "component_name": key.name, **body}
            for key, component in self._components.items()
            for body in component.parameter_wire_bodies()
        ]
        return data

    def get(self, key: ComponentKey) -> ComponentModel | None:
        return self._components.get(key)

    def get_of_class(
        self, component_class: type[ComponentModelType], name: str
    ) -> ComponentModelType | None:
        type_name = component_type_name(component_class)
        self.verify_component_type(type_name)
        stored = self._components.get(ComponentKey(name=name, component_type=type_name))
        if isinstance(stored, component_class):
            return stored
        return None

    def add_or_replace(self, component: ComponentModel) -> ComponentModel | None:
        """Add a component, or replace an existing one under the same key.

        Returns the replaced component, or None. A series rides on its component,
        so replacing a component replaces its series with the replacement's own:
        the replacement brings whatever series it carries, and the displaced
        component's series go with it.
        """
        key = component.component_key
        result = self._components.get(key)
        self._components[key] = component
        return result

    # -- parameters (per-timestep series) -----------------------------------

    def parameters_for(self, key: ComponentKey) -> list[Parameter]:
        """All parameters attached to a component, in attribute order.

        A read-only view; a series is attached and removed on the component
        itself (``component.set_parameter`` / ``component.attribute = [...]``),
        not through the network.
        """
        component = self._components.get(key)
        if component is None:
            return []
        return list(component.parameters)

    def effective_value(
        self,
        key: ComponentKey,
        attribute: str,
    ) -> ExtendedFloat | tuple[ExtendedFloat, ...] | None:
        """The value in force for a component attribute: series if present, else static.

        Returns ``None`` when the component is not present; otherwise delegates to
        the component (its series if attached, else its static scalar, else None).
        """
        component = self._components.get(key)
        if component is None:
            return None
        return component.effective_value(attribute)

    def remove_if_present(self, key: ComponentKey) -> ComponentModel | None:
        """Remove an attached component from the network if present.

        Returns None if the component is not present, otherwise the removed
        component. Any parameters attached to it are removed with it - they ride
        on the component, so orphaning is structurally impossible.
        """
        return self._components.pop(key, None)

    @overload
    def of_type(self, component_type: str | ComponentType) -> list[ComponentModel]: ...

    @overload
    def of_type(self, component_type: type[ComponentModelType]) -> list[ComponentModelType]: ...

    def of_type(self, component_type: str | ComponentType | type[ComponentModel]) -> list[Any]:
        """All components of one type, in insertion order.

        The type may be a type name, a ComponentType, or a component class. A
        ComponentType whose framework does not match this network's yields an
        empty list; the class form matches on ``isinstance``, so a component
        stored as a plain ComponentModel is not one of them.
        """
        if isinstance(component_type, type):
            return self._of_class(component_type)
        return self._of_type_name(component_type)

    def _of_class(self, component_class: type[ComponentModelType]) -> list[ComponentModelType]:
        self.verify_component_type(component_type_name(component_class))
        return [c for c in self._components.values() if isinstance(c, component_class)]

    def verify_component_type(self, type_name: str) -> None:
        """A no-op when the framework isn't registered, so an unvalidated network
        stays usable."""
        if Framework.is_registered(self.framework_name):
            self.framework.require_component_type(type_name)

    def _of_type_name(self, component_type: str | ComponentType) -> list[ComponentModel]:
        """A ComponentType whose framework_name doesn't match this network's framework
        (tidied-name comparison) yields an empty list — it isn't a valid type here."""
        if isinstance(component_type, ComponentType):
            if not Framework.component_type_matches_framework(component_type, self.framework_name):
                return []
            return self._of_normalised_type(component_type.name)
        if isinstance(component_type, str):
            return self._of_normalised_type(component_type)
        raise TypeError(f"component type must be str or ComponentType, not {component_type!r}")

    def _of_normalised_type(self, type_name: str) -> list[ComponentModel]:
        type_label = "component type"
        normalised_type = NamedModel.normalise_name(type_name, type_label)
        return [
            c
            for c in self._components.values()
            if NamedModel.normalise_name(c.component_type, type_label) == normalised_type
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
