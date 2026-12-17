from __future__ import annotations

import hashlib
import json
import math
import warnings
from collections import Counter
from collections.abc import Collection, Iterable, Iterator, Mapping, Sequence, Set
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any, NamedTuple, Self, overload, override

import numpy as np
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    FieldSerializationInfo,
    PrivateAttr,
    SerializationInfo,
    ValidationError,
    computed_field,
    field_serializer,
    field_validator,
    model_serializer,
    model_validator,
)
from pydantic_core import InitErrorDetails
from pydantic_core.core_schema import (
    SerializerFunctionWrapHandler,
    ValidatorFunctionWrapHandler,
)

from tz_ps_models.component import (
    ComponentKey,
    ComponentModel,
    ComponentModelType,
    ComponentType,
    get_component_type_name,
)
from tz_ps_models.component_selection import ColumnSelection, ComponentKeyPage
from tz_ps_models.constraints import CustomConstraint, normalise_constraints
from tz_ps_models.derived_values import (
    DerivedValue,
    normalise_derived_values,
    serialize_derived_values,
)
from tz_ps_models.dimensions import (
    DimensionProblem,
    DimensionType,
    NetworkDimension,
    find_member_problem,
    list_dimension_problems,
)
from tz_ps_models.errors import (
    Inconsistency,
    InvalidDimensionsError,
    InvalidNetworkValuesError,
    InvalidSnapshotWeightingsError,
    MalformedParameterError,
    SeriesLengthMismatchError,
    StructuredTimestepsError,
    UndeclaredComponentWarning,
    UnknownFeatureError,
)
from tz_ps_models.expressions import TimeAxis
from tz_ps_models.features import (
    DIMENSIONS_FEATURE,
    REQUIRES_KEY,
    find_required_features,
    list_unknown_features,
)
from tz_ps_models.float_array import FloatArray, normalise_metadata_value, serialize_json_number
from tz_ps_models.framework import ComponentModelFramework, Framework, find_declared_kind
from tz_ps_models.parameter import Parameter, ReferenceStrength, ValueKind
from tz_ps_models.references import (
    UnresolvedReference,
    build_standard_type_names,
    list_unresolved_references,
)
from tz_ps_models.run_result import OBJECTIVE
from tz_ps_models.series_table import HeldSeries, SeriesIdentity
from tz_ps_models.snapshot_weightings import (
    HOURS_IN_A_YEAR,
    PartYearInvestment,
    SnapshotWeightings,
    UnscaledInvestment,
    WeightingProblem,
    build_full_snapshot_weightings,
    list_declared_weighting_names,
    list_snapshot_weighting_problems,
    list_zero_weighting_problems,
    normalise_snapshot_weightings,
)
from tz_ps_models.types import (
    NamedModel,
    NetworkStatus,
    StorableText,
    validate_addressable_name,
    validate_storable_text,
)
from tz_ps_models.values import (
    MetadataValue,
    is_metadata_value,
    normalise_timestep,
    validate_storable_metadata,
)
from tz_ps_models.version import VersionId, VersionInfo

_PARAMETERS_LEFT_OUT: Mapping[str, str] = {"parameters": "left out"}
"""A dump context, matched by identity, for a dump without the network-level list."""

_SERIES_AS_LENGTHS: Mapping[str, str] = {"series": "as lengths"}
"""A dump context, matched by identity, for a dump that writes no value of a series."""


class NetworkKey(NamedTuple):
    """The identity key for a network record in the warehouse: (project, name).

    A NamedTuple so it is hashable, immutable, and unpackable, mirroring
    ``ComponentKey``.
    """

    project: str
    name: str


def normalise_timesteps(value: Any) -> tuple[str, ...]:
    """Convert a raw timestep sequence to unique, ordered strings.

    The input must be an *ordered* sequence of scalar timesteps: strings,
    byte blobs, mappings and sets are rejected (a mapping would silently drop
    its values, a set has no source order to preserve). Each timestep is
    canonicalised by ``normalise_timestep``; uniqueness is validated *after*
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

    timesteps = [validate_storable_text(_normalise_one_timestep(item)) for item in raw]

    duplicates = sorted({s for s, count in Counter(timesteps).items() if count > 1})
    if duplicates:
        raise ValueError(f"timesteps are not unique after canonicalisation: {duplicates}")
    return tuple(timesteps)


def _normalise_one_timestep(item: Any) -> str:
    """One timestep of the network's own axis, which names that axis when it refuses a
    label: the same refusal also reads one series's index, where the axis is not at fault.
    """
    try:
        return normalise_timestep(item)
    except StructuredTimestepsError as structured:
        raise StructuredTimestepsError(f"the time axis holds {structured}") from structured


def _build_network_identity(document: Mapping[str, Any]) -> str:
    project, name = document.get("project_name"), document.get("name")
    return f"{project}/{name}" if project else str(name)


def _build_problem(key: ComponentKey, parameter: Parameter, message: str) -> Inconsistency:
    return Inconsistency(key.component_type, key.name, parameter.attribute, message)


class NetworkModel(NamedModel):
    """A named collection of components, unique per (component_type, name).

    The network owns the components and the shared ``timesteps`` axis. A
    per-timestep series is owned by the component it belongs to and is set there
    (``component.set_parameter`` or ``component.attribute = [...]``); the network
    only projects those series into the wire ``parameters`` list and offers
    read-only views (``list_component_parameters``, ``find_value``). A series must have
    one value per timestep. Because a series is set on a component that does not
    know the timesteps, that check runs at the network boundary - ``validate_values()``,
    called explicitly and by save and solve - rather than on assignment.
    """

    @field_validator("name")
    @classmethod
    def _validate_addressable_name(cls, name: str) -> str:
        return validate_addressable_name(name)

    framework_name: str = Field(description="Name of the framework the network is built upon.")

    @field_validator("framework_name")
    @classmethod
    def _validate_framework(cls, framework: str) -> str:
        return validate_storable_text(NamedModel.normalise_name(framework, "framework name"))

    project_name: str = Field(
        default="", description="Name of the project this network belongs to."
    )

    description: StorableText = Field(
        default="", description="What this network is, in the modeller's words."
    )

    status: NetworkStatus = Field(
        default=NetworkStatus.NOT_RUN,
        description="What the last solve made of this network.",
    )

    metadata: dict[str, MetadataValue] = Field(
        default_factory=dict,
        description="Network-level values the last solve produced, such as the objective.",
    )

    @field_validator("metadata")
    @classmethod
    def _validate_metadata_values(cls, metadata: dict[str, Any]) -> dict[str, Any]:
        metadata = {name: normalise_metadata_value(value) for name, value in metadata.items()}
        for name, value in metadata.items():
            if not is_metadata_value(value):
                raise ValueError(
                    f"network metadata {name!r} is not a supported value type ({type(value)})"
                )
            validate_storable_metadata(name, value)
        if OBJECTIVE in metadata:
            metadata = {**metadata, OBJECTIVE: _check_objective(metadata[OBJECTIVE])}
        return dict(sorted(metadata.items()))

    @field_serializer("metadata")
    def _serialize_metadata(
        self, metadata: dict[str, MetadataValue], info: FieldSerializationInfo
    ) -> dict[str, Any]:
        if not info.mode_is_json():
            return metadata
        return {name: serialize_json_number(value) for name, value in metadata.items()}

    @field_validator("project_name")
    @classmethod
    def _validate_project(cls, project: str) -> str:
        if project.strip() != project:
            raise ValueError(f"project {project!r} has leading/trailing whitespace")
        if project == "":
            return project
        return validate_addressable_name(project)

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
    be unique after canonicalisation. See ``normalise_timesteps``.

    Canonicalisation is by *representation*, not deep value: a ``datetime`` (a
    pandas ``Timestamp`` is one) is written ``2013-01-01 00:00:00``, while a bare
    ``numpy.datetime64`` falls through to ``str()``, so the caller is responsible for
    handing a consistent representation. The PyPSA adapter satisfies this by passing
    a pandas ``DatetimeIndex`` of ``Timestamp``. Integer-valued numbers are normalised
    (``1`` and ``1.0`` both become ``"1"``) so a series built from either
    representation aligns. A series still matches labels written in another date and
    time form, by ``find_unmatched_timestep``."""

    @field_validator("timesteps", mode="before")
    @classmethod
    def _normalise_timesteps(cls, value: Any) -> tuple[str, ...]:
        return normalise_timesteps(value)

    @field_serializer("timesteps")
    def _serialize_timesteps(self, data: tuple[str, ...]) -> list[str]:
        return list(data)

    snapshot_weightings: SnapshotWeightings = Field(
        default_factory=dict,
        exclude_if=lambda held: not held,
        description=(
            "The hours each snapshot stands for in a solve, by weighting name. A weighting "
            "not held is 1 at every snapshot."
        ),
    )

    @field_validator("snapshot_weightings", mode="before")
    @classmethod
    def _normalise_snapshot_weightings(cls, value: Any) -> SnapshotWeightings:
        return normalise_snapshot_weightings(value)

    dimensions: tuple[NetworkDimension, ...] = Field(
        default=(),
        exclude_if=lambda held: not held,
        description=(
            "The dimensions the network holds beside time, each with its labels. An "
            "attribute holds a member for a label whose value differs from its own."
        ),
    )

    @property
    def requires(self) -> tuple[str, ...]:
        """The document features a reader must know to read this network, worked out from
        what it holds. A dump writes them, and a parse checks them and keeps none."""
        return (DIMENSIONS_FEATURE,) if self.dimensions else ()

    constraints: tuple[CustomConstraint, ...] = Field(
        default=(),
        description="Custom constraints a solve applies, in the modeller's order.",
    )

    @field_validator("constraints", mode="before")
    @classmethod
    def _normalise_constraints(cls, value: Any) -> tuple[CustomConstraint, ...]:
        return normalise_constraints(value)

    @field_serializer("constraints")
    def _serialize_constraints(self, data: tuple[CustomConstraint, ...]) -> list[dict[str, Any]]:
        return _serialize_constraint_list(data)

    derived_values: tuple[DerivedValue, ...] = Field(
        default=(),
        description="Formulas over a solved run's results, in the modeller's order.",
    )

    @field_validator("derived_values", mode="before")
    @classmethod
    def _normalise_derived_values(cls, value: Any) -> tuple[DerivedValue, ...]:
        return normalise_derived_values(value)

    @field_serializer("derived_values")
    def _serialize_derived_values(self, data: tuple[DerivedValue, ...]) -> list[dict[str, Any]]:
        return serialize_derived_values(data)

    _components: dict[ComponentKey, ComponentModel] = PrivateAttr(default_factory=dict)

    def __eq__(self, other: object) -> bool:
        if isinstance(other, NetworkModel):
            if self.name != other.name:
                return False
            if self.project_name != other.project_name:
                return False
            if self.framework_name != other.framework_name:
                return False
            if self.description != other.description:
                return False
            if self.timesteps != other.timesteps:
                return False
            if self.snapshot_weightings != other.snapshot_weightings:
                return False
            if self.dimensions != other.dimensions:
                return False
            if self.constraints != other.constraints:
                return False
            if self.derived_values != other.derived_values:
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
        # the tuple to pydantic. A series aligns to timestep values, so changing
        # the timesteps while series are attached can misalign them; that
        # alignment is validated at the network boundary (a later step), not
        # guarded here.
        if name == "timesteps":
            value = normalise_timesteps(value)
        super().__setattr__(name, value)

    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Any:
        # model_copy(update=...) bypasses __setattr__ and does not validate the
        # update, so canonicalise the timesteps update to the declared tuple.
        if update is not None and "timesteps" in update:
            update = {**update, "timesteps": normalise_timesteps(update["timesteps"])}
        if update is not None and "snapshot_weightings" in update:
            update = {
                **update,
                "snapshot_weightings": normalise_snapshot_weightings(update["snapshot_weightings"]),
            }
        if update is not None and "constraints" in update:
            update = {**update, "constraints": normalise_constraints(update["constraints"])}
        if update is not None and "derived_values" in update:
            update = {
                **update,
                "derived_values": normalise_derived_values(update["derived_values"]),
            }
        return super().model_copy(update=update, deep=deep)

    def __deepcopy__(self, memo: dict[int, Any] | None = None) -> Any:
        # A component's own deep copy detaches it, but the copied network still holds it.
        copied = super().__deepcopy__(memo)
        for component in copied._components.values():
            component._is_attached = True
        return copied

    @classmethod
    @override
    def model_validate(cls, obj: Any, **kwargs: Any) -> Self:
        # Here and not in the validator below: pydantic turns an error that a validator
        # raises into a ValidationError, which every warehouse reads as a corrupt record.
        if isinstance(obj, Mapping):
            if unknown := list_unknown_features(obj):
                raise UnknownFeatureError(unknown, _build_network_identity(obj))
            # The validator below reads only a dict as a stored document.
            obj = dict(obj)
        return super().model_validate(obj, **kwargs)

    @model_validator(mode="wrap")
    @classmethod
    def _model_validator(cls, data: Any, handler: ValidatorFunctionWrapHandler) -> NetworkModel:
        from tz_ps_models.framework import get_framework_or_fallback

        if isinstance(data, dict) and REQUIRES_KEY in data:
            if find_required_features(data) is None:
                raise ValueError(f"{REQUIRES_KEY} must be a list of feature names")
            if unknown := list_unknown_features(data):
                raise UnknownFeatureError(unknown, _build_network_identity(data))
            # The list is worked out from what the network holds, so none is kept.
            data = {key: value for key, value in data.items() if key != REQUIRES_KEY}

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
        if result.status is NetworkStatus.NOT_RUN and not result.metadata:
            # Before build_component, not after: a generated class forbids an extra, so
            # an output in a raw body raises there rather than reaching the drop below.
            raw_components = _raw_components_without_outputs(fw, raw_components)
        components: list[ComponentModel] = []
        for c in raw_components:
            if isinstance(c, ComponentModel):
                components.append(c)
            elif isinstance(c, dict):
                built = load_component(fw, c)
                if not isinstance(built, ComponentModel):
                    raise TypeError(
                        f"component factory must return ComponentModel, got {type(built)}"
                    )
                components.append(built)
            else:
                raise TypeError(f"components entries must be dict or ComponentModel, got {type(c)}")

        # Not set_components: reading a stored network is not an edit, and clearing
        # its results is what an edit does.
        result._install_components(components)
        # The parameters go on last, once the components they attach to exist, routing
        # each onto its owning component.
        result._add_parameters(raw_parameters)
        if result.status is NetworkStatus.NOT_RUN and not result.metadata:
            # A document claiming it never ran must hold no output, or clear_results
            # returns early and keeps one for ever.
            result._drop_every_output()

        return result

    def _add_parameters(self, raw_parameters: Any) -> None:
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
            # trust and (deferred) length live on the component's add_serialized_parameter.
            body = {k: v for k, v in raw.items() if k not in identity_keys}
            component.add_serialized_parameter(body)

    @computed_field  # type: ignore
    @property
    def components(self) -> tuple[ComponentModel, ...]:
        """All components, ordered by key.

        Not insertion order: two networks holding the same components have to
        serialize to the same bytes, whatever order they were assembled in.
        """
        return tuple(component for _, component in self._components_by_key())

    def _components_by_key(self) -> list[tuple[ComponentKey, ComponentModel]]:
        return sorted(self._components.items(), key=lambda item: item[0])

    def set_components(self, components: list[ComponentModel]) -> None:
        self._install_components(components)
        # Do not call clear_results here. Its guard skips the walk when the status reads
        # NOT_RUN, and the arriving components can hold an output whatever the status says.
        self._clear_results_now()

    def _install_components(self, components: list[ComponentModel]) -> None:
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
        for component in self._components.values():
            component._is_attached = False
        for component in new_components.values():
            component._is_attached = True
        self._components = new_components

    @field_serializer("components")
    def _serialize_components(
        self, data: tuple[ComponentModel, ...], info: FieldSerializationInfo
    ) -> list[dict[str, Any]]:
        # Each component serializes its own body (series excluded); the network
        # only collects them.
        return [c.serialize_stored_body(info.mode) for c in data]

    @property
    def parameters(self) -> tuple[Parameter, ...]:
        """Every attached parameter, assembled across components (a read view).

        Deterministic order: component key, then each component's own attribute
        order. The parameters carry no component identity; the wire form adds
        that (see ``_serialize_model``)."""
        return tuple(
            parameter
            for _, component in self._components_by_key()
            for parameter in component.parameters
        )

    def list_input_series(self) -> list[SeriesIdentity]:
        """Every series a solve did not write, in component key order. A component type
        the framework does not declare cannot name an output, so all its series count."""
        return [
            SeriesIdentity(key.component_type, key.name, parameter.attribute)
            for key, component in self._components_by_key()
            for parameter in component.parameters
            if parameter.value_kind is ValueKind.SERIES
            and parameter.values.size
            and not self._is_output(key.component_type, parameter.attribute)
        ]

    def _is_output(self, component_type: str, attribute: str) -> bool:
        declared = self.find_component_type(component_type)
        return declared is not None and declared.is_output_attribute(attribute)

    @model_serializer(mode="wrap")
    def _serialize_model(
        self, handler: SerializerFunctionWrapHandler, info: SerializationInfo
    ) -> dict[str, Any]:
        # ``parameters`` is a plain read view, not a serialized field, so the wire
        # list is assembled here, once per dump, each entry led by its owning
        # component_type / component_name. Doing it here rather than via a computed
        # field plus a field serializer avoids building every component's
        # parameters twice on each dump.
        data: dict[str, Any] = handler(self)
        if info.context is _PARAMETERS_LEFT_OUT:
            return data
        if self.requires:
            data[REQUIRES_KEY] = list(self.requires)
        data["parameters"] = [
            {"component_type": key.component_type, "component_name": key.name, **body}
            for key, component in self._components_by_key()
            for body in _serialize_component_parameters(component, info)
        ]
        return data

    def serialize_with_series_lengths(self) -> dict[str, Any]:
        """The JSON dump, with each series as its identity and a ``length`` in place of its
        values, which ``iterate_series_values`` gives."""
        dumped: dict[str, Any] = self.model_dump(mode="json", context=_SERIES_AS_LENGTHS)
        return dumped

    @classmethod
    def parse_with_series_values(
        cls, document: Mapping[str, Any], series_values: Mapping[SeriesIdentity, FloatArray]
    ) -> NetworkModel:
        """The model of a document that ``serialize_with_series_lengths`` wrote, whose series
        take their values from ``series_values``. Raises SeriesLengthMismatchError for a series
        whose values are absent or hold another count."""
        awaiting = NetworkAwaitingSeries.parse(document)
        awaiting.add_series_values(series_values)
        return awaiting.build_network()

    def has_a_generic_component_its_framework_declares(self) -> bool:
        """Whether a component is a plain ``ComponentModel`` of a type the framework
        declares.

        Such a component holds each value as the caller gave it, where a parse of this
        network's document builds the framework's own model and takes the value through
        that model's validation, so the two disagree about a value such as the text
        ``"false"``. A caller that must answer the same as a parse asks this first.
        """
        from tz_ps_models.framework import get_framework_or_fallback

        framework = get_framework_or_fallback(self.framework_name)
        return any(
            type(component) is ComponentModel
            and framework.find_component_type(component.component_type) is not None
            for component in self._components.values()
        )

    def build_without_series(self) -> NetworkModel:
        """This network with every per-timestep series dropped.

        It must answer what ``parse_network_without_series`` answers for the document this
        network serializes to: a caller that holds the model takes this rather than
        parsing that document again. That holds while
        ``has_a_generic_component_its_framework_declares`` is False.
        """
        built: NetworkModel = self.model_copy()
        built._components = {}
        built._install_components(
            [_build_component_without_series(held) for held in self._components.values()]
        )
        if built.status is NetworkStatus.NOT_RUN and not built.metadata:
            built._drop_every_output()
        return built

    def iterate_series_values(self) -> Iterator[tuple[SeriesIdentity, FloatArray]]:
        """The array each series holds, with no copy."""
        for key, component in self._components_by_key():
            for parameter in component.parameters:
                if parameter.value_kind is ValueKind.SERIES:
                    identity = SeriesIdentity(key.component_type, key.name, parameter.attribute)
                    yield identity, parameter.values

    def hash_content(self) -> str:
        """A SHA-256 of everything the dump holds, with each parameter's numbers read as
        their bytes, so that no series becomes text."""
        digest = hashlib.sha256(self.model_dump_json(context=_PARAMETERS_LEFT_OUT).encode())
        for key, component in self._components_by_key():
            for parameter in component.parameters:
                digest.update(_build_parameter_header(key, parameter))
                digest.update(np.ascontiguousarray(parameter.x_values))
                digest.update(np.ascontiguousarray(parameter.values))
        return digest.hexdigest()

    def find_component(self, key: ComponentKey) -> ComponentModel | None:
        return self._components.get(key)

    def find_component_of_class(
        self, component_class: type[ComponentModelType], name: str
    ) -> ComponentModelType | None:
        type_name = get_component_type_name(component_class)
        self.validate_component_type(type_name)
        stored = self._components.get(ComponentKey(name=name, component_type=type_name))
        if isinstance(stored, component_class):
            return stored
        return None

    def add_or_replace(self, component: ComponentModel) -> ComponentModel | None:
        """Add a component, or replace an existing one under the same key.

        Returns the replaced component, or None. A series rides on its component,
        so replacing a component replaces its series with the replacement's own:
        the replacement brings whatever input series it carries, its outputs go,
        and the displaced component's series go with it.
        """
        key = component.component_key
        result = self._components.get(key)
        if result is not None:
            result._is_attached = False
        self._components[key] = component
        component._is_attached = True
        self.clear_results_including(component)
        return result

    def set_component(self, key: ComponentKey, component: ComponentModel) -> None:
        """Put ``component`` in the place of the one held under ``key``, under its own
        key, so a component given a new name keeps its position in memory. A saved
        network holds its components in key order, so after a save it reads back at its
        new name's place.
        Raises ``ValueError`` when another component already holds that key."""
        held = self._components.get(key)
        components = [
            component if stored is held else stored for stored in self._components.values()
        ]
        if held is None:
            components.append(component)
        self._install_components(components)
        self.clear_results_including(component)

    # -- results ------------------------------------------------------------

    def clear_results_including(self, component: ComponentModel) -> None:
        """Clear the results, and drop ``component``'s outputs whatever the status says.

        ``clear_results`` returns before it looks at a component when the status already
        reads NOT_RUN, so a component that arrives, or is edited, needs this instead.
        """
        self._drop_outputs_of(component)
        self.clear_results()

    def clear_results(self) -> None:
        """Drop every value the last solve produced, and report as never run.

        Called by each edit the network owns, so a model can never be stored
        claiming results for inputs it no longer has. What counts as an output is
        asked of the ``ComponentType``, which is the one place that rule lives.

        The guard keeps the cost of an edit constant: without it each of N edits
        walks N components. Every path that brings an output in drops it itself, so
        the guard never has to prove the network holds none.
        """
        if self.status is NetworkStatus.NOT_RUN and not self.metadata:
            return
        self._clear_results_now()

    def _clear_results_now(self) -> None:
        self._drop_every_output()
        self.metadata = {}
        self.status = NetworkStatus.NOT_RUN

    def _drop_every_output(self) -> None:
        for component in self._components.values():
            self._drop_outputs_of(component)

    def _drop_outputs_of(self, component: ComponentModel) -> None:
        component_type = self.find_component_type(component.component_type)
        if component_type is None:
            return
        component.drop_outputs(component_type)

    def find_component_type(self, name: str) -> ComponentType | None:
        """The component type this network's framework declares under ``name``, or None.

        None when the framework is not registered, or declares no such type: an edit
        must still work, and nothing can be called an output without it.

        Matched exactly, as ``Framework.find_component_type`` matches. The HTTP
        vocabulary's ``declared_type_named`` lowercases first and is a different rule.
        """
        from tz_ps_models.framework import Framework

        if not Framework.is_registered(self.framework_name):
            return None
        return self.framework.find_component_type(name)

    # -- parameters ---------------------------------------------------------

    def list_unresolved_references(
        self, components: Collection[ComponentModel] | None = None
    ) -> list[UnresolvedReference]:
        """Every reference of ``components``, or of every component this network holds, that
        names no component this network holds. A scoped call resolves each reference against
        the whole network, so it answers what a whole-network call answers for those
        components."""
        if not Framework.is_registered(self.framework_name):
            return []
        framework = self.framework
        return list_unresolved_references(
            self._components.values() if components is None else components,
            framework.component_types,
            build_standard_type_names(framework),
            resolved_by=self._components.values(),
        )

    def validate_values(
        self, unresolved_references: Sequence[UnresolvedReference] | None = None
    ) -> None:
        """Check every held parameter against what its framework declares, every
        required reference against the components held, and the network against the
        framework's own rules (``Framework.list_network_problems``), and raise one error
        naming every problem.

        Of a parameter: that its kind matches the framework's, that a constant holds
        one value and a series one per timestep, and that a curve can be solved. A
        kind the framework contradicts, and a curve on an attribute that takes none,
        are each reported alone, because the other checks of that value assume they
        hold.

        Every component this model holds, whatever a caller is about to write: a write to
        one component is refused while another holds a required reference that names nothing
        (``component_references.feature``).

        A model that holds every component of its network therefore checks every component.
        A caller holding part of one passes ``unresolved_references``, read from storage,
        because a reference of a component this model does not hold cannot be walked here;
        the parameter checks still read only what this model holds.

        Called explicitly, and by save and solve. Not called when a parameter or a
        component is attached: a component does not know the network's timesteps,
        and a network may be built in any order, so a reference need not resolve
        until then.
        """
        problems: list[Inconsistency | UnresolvedReference] = []
        dimension_types = self.dimension_types
        for component in self._components.values():
            key = component.component_key
            for parameter in component.parameters:
                problems.extend(self._list_parameter_problems(key, component, parameter))
                if dimension_types and "[" in parameter.attribute:
                    problems.extend(self._list_member_problems(key, parameter, dimension_types))
        held = (
            self.list_unresolved_references()
            if unresolved_references is None
            else unresolved_references
        )
        problems.extend(
            unresolved for unresolved in held if unresolved.strength is ReferenceStrength.REQUIRED
        )
        problems.extend(self._list_framework_problems())
        if problems:
            raise InvalidNetworkValuesError(
                sorted(problems, key=lambda each: (each.component_type, each.name, each.attribute))
            )

    def build_snapshot_weightings(self) -> SnapshotWeightings:
        """Every weighting the framework declares, each with one value per snapshot. A
        network whose framework is not registered answers the weightings it holds."""
        return build_full_snapshot_weightings(
            self.snapshot_weightings, self._list_declared_weighting_names(), len(self.timesteps)
        )

    def build_time_axis(self) -> TimeAxis:
        """Each timestep with the framework's ``energy_weighting_name`` weighting, or 1 where
        it names none or is not registered."""
        framework = self._find_framework()
        name = None if framework is None else framework.energy_weighting_name
        weightings = (
            (1.0,) * len(self.timesteps) if name is None else self.build_snapshot_weightings()[name]
        )
        return TimeAxis(tuple(self.timesteps), tuple(weightings))

    def set_snapshot_weightings(self, weightings: Mapping[str, Sequence[float]]) -> None:
        """Replace every weighting: a name left out is 1 at every snapshot. A change drops
        the results. Raises InvalidSnapshotWeightingsError, changing nothing, for a name the
        framework does not declare, a count that is not the snapshot count, or a value
        that is not a number, is negative or is not finite."""
        self._validate_snapshot_weightings(weightings)
        previous = self.snapshot_weightings
        self.snapshot_weightings = normalise_snapshot_weightings(weightings)
        if self.snapshot_weightings != previous:
            self.clear_results()

    def set_dimensions(self, dimensions: Iterable[NetworkDimension]) -> None:
        """Replace every dimension. A change drops the results. Raises
        InvalidDimensionsError, changing nothing, for a dimension the framework does not
        declare, a label key or name that breaks a rule, or weights that do not fit the
        labels. A member that names a label the new dimensions leave out is refused by
        ``validate_values``, not here."""
        held = tuple(dimensions)
        self._validate_dimensions(held)
        previous = self.dimensions
        self.dimensions = held
        if held != previous:
            self.clear_results()

    @property
    def dimension_types(self) -> tuple[DimensionType, ...]:
        """The dimensions the framework declares, and none while it is not registered."""
        framework = self._find_framework()
        return () if framework is None else framework.dimension_types

    def validate_members(self) -> None:
        """Raises InvalidNetworkValuesError for each member that names a dimension or a
        label this network does not hold. ``validate_values`` makes this check among its
        others; this is for a caller that makes no other."""
        declared = self.dimension_types
        if not declared:
            return
        problems = [
            problem
            for component in self._components.values()
            for parameter in component.parameters
            if "[" in parameter.attribute
            for problem in self._list_member_problems(component.component_key, parameter, declared)
        ]
        if problems:
            raise InvalidNetworkValuesError(problems)

    def validate_dimensions(self) -> None:
        """Raises InvalidDimensionsError for a held dimension that breaks a rule. A stored
        network loads whatever it holds, so a save makes this check."""
        self._validate_dimensions(self.dimensions)

    def _validate_dimensions(self, dimensions: Sequence[NetworkDimension]) -> None:
        if problems := self._list_dimension_problems(dimensions):
            raise InvalidDimensionsError(problems)

    def _list_dimension_problems(
        self, dimensions: Sequence[NetworkDimension]
    ) -> list[DimensionProblem]:
        framework = self._find_framework()
        if framework is None:
            return []
        return list_dimension_problems(
            dimensions, framework_name=framework.name, declared=framework.dimension_types
        )

    def _list_member_problems(
        self, key: ComponentKey, parameter: Parameter, declared: Sequence[DimensionType]
    ) -> list[Inconsistency]:
        message = find_member_problem(parameter.attribute, self.dimensions, declared)
        if message is None:
            return []
        return [Inconsistency(key.component_type, key.name, parameter.attribute, message)]

    def find_part_year_investment(self) -> PartYearInvestment | None:
        """The hours the framework's money weighting stands for, when they are less than a
        year and a component holds its ``part_year_cost_attribute``, which the solve then
        charges for those hours only. None unless the framework declares both."""
        framework = self._find_framework()
        if framework is None or (name := framework.money_weighting_name) is None:
            return None
        cost = framework.part_year_cost_attribute
        if cost is None:
            return None
        hours = sum(self.build_snapshot_weightings()[name])
        if hours >= HOURS_IN_A_YEAR or math.isclose(hours, HOURS_IN_A_YEAR):
            return None
        if all(component.find_value(cost) is None for component in self.components):
            return None
        return PartYearInvestment(hours, name)

    def find_unscaled_investment(self, hours_before: float) -> UnscaledInvestment | None:
        """The hours the timesteps stand for, when they are not ``hours_before`` and a
        component the solve sizes holds the framework's ``unscaled_cost_attribute``, which
        the solve then charges in full beside operating costs for those hours. None unless
        the framework declares that attribute."""
        framework = self._find_framework()
        if framework is None or (cost := framework.unscaled_cost_attribute) is None:
            return None
        hours = self.calculate_money_hours()
        if math.isclose(hours, hours_before):
            return None
        part_year = framework.part_year_cost_attribute
        if not any(
            framework.is_extendable(component)
            and _holds_a_cost(component, cost)
            and (part_year is None or component.find_value(part_year) is None)
            for component in self.components
        ):
            return None
        return UnscaledInvestment(hours, hours_before, framework.money_weighting_name)

    def calculate_money_hours(self) -> float:
        """The sum of the framework's money weighting, or the snapshot count where the
        framework names none."""
        framework = self._find_framework()
        if framework is None or (name := framework.money_weighting_name) is None:
            return float(len(self.timesteps))
        return sum(self.build_snapshot_weightings()[name])

    def validate_snapshot_weightings(self) -> None:
        """Raises InvalidSnapshotWeightingsError for a held weighting that no longer fits the
        network, such as one whose count is not the snapshot count."""
        self._validate_snapshot_weightings(self.snapshot_weightings)

    def validate_money_weighting(self) -> None:
        """Raises InvalidSnapshotWeightingsError for a money weighting of 0 at any snapshot,
        where the framework refuses one. A network may hold one, so only a solve makes this
        check."""
        framework = self._find_framework()
        if framework is None or (name := framework.money_weighting_name) is None:
            return
        if not framework.is_zero_money_weighting_refused:
            return
        held = self.build_snapshot_weightings()[name]
        if problems := list_zero_weighting_problems(name, held, self.timesteps):
            raise InvalidSnapshotWeightingsError(problems, held.count(0) - len(problems))

    def holds_snapshot_weightings(self, weightings: Mapping[str, Sequence[float]]) -> bool:
        """Whether ``set_snapshot_weightings`` would change nothing. A set it refuses is
        never held."""
        if self._list_snapshot_weighting_problems(weightings):
            return False
        return normalise_snapshot_weightings(weightings) == self.snapshot_weightings

    def _validate_snapshot_weightings(self, weightings: Mapping[str, Sequence[float]]) -> None:
        if problems := self._list_snapshot_weighting_problems(weightings):
            raise InvalidSnapshotWeightingsError(problems)

    def _list_snapshot_weighting_problems(
        self, weightings: Mapping[str, Sequence[float]]
    ) -> list[WeightingProblem]:
        framework = self._find_framework()
        return list_snapshot_weighting_problems(
            weightings,
            framework_name=self.framework_name if framework is None else framework.name,
            declared=self._list_declared_weighting_names(),
            snapshot_count=len(self.timesteps),
        )

    def _list_declared_weighting_names(self) -> list[str]:
        return list_declared_weighting_names(self.framework_name, self.snapshot_weightings)

    def _find_framework(self) -> Framework | None:
        if not Framework.is_registered(self.framework_name):
            return None
        return Framework.get(self.framework_name)

    def _list_framework_problems(self) -> list[Inconsistency]:
        if not Framework.is_registered(self.framework_name):
            return []
        return self.framework.list_network_problems(self)

    def _list_parameter_problems(
        self, key: ComponentKey, component: ComponentModel, parameter: Parameter
    ) -> list[Inconsistency]:
        if parameter.value_kind is ValueKind.CURVE:
            # A curve has no time axis to count against, and ``SeriesSupport``
            # describes time rather than curves, so its declared kind refuses every
            # curve on a static attribute. A curve has its own rules instead.
            return self._list_curve_problems(key, component, parameter)
        contradicted = self._find_contradicted_kind(key, component, parameter)
        if contradicted is not None:
            return [contradicted]
        miscounted = self._find_wrong_count(key, parameter)
        return [] if miscounted is None else [miscounted]

    def _find_contradicted_kind(
        self, key: ComponentKey, component: ComponentModel, parameter: Parameter
    ) -> Inconsistency | None:
        declared = find_declared_kind(
            component.component_type, parameter.attribute, self.framework_name
        )
        if declared is None or declared is parameter.value_kind:
            return None
        return _build_problem(
            key,
            parameter,
            f"holds {parameter.attribute!r} as a {parameter.value_kind.value}, but this "
            f"framework says it is a {declared.value}",
        )

    def _find_wrong_count(self, key: ComponentKey, parameter: Parameter) -> Inconsistency | None:
        expected = 1 if parameter.value_kind is ValueKind.CONSTANT else len(self.timesteps)
        held = len(parameter.values)
        if held == expected:
            return None
        holding = f"holds {held} value{'' if held == 1 else 's'} for"
        if parameter.value_kind is ValueKind.CONSTANT:
            message = (
                f"{holding} constant {parameter.attribute!r}, but a constant holds exactly one"
            )
        else:
            message = (
                f"{holding} {parameter.attribute!r}, but the network has "
                f"{expected} timestep{'' if expected == 1 else 's'}"
            )
        return _build_problem(key, parameter, message)

    def _list_curve_problems(
        self, key: ComponentKey, component: ComponentModel, parameter: Parameter
    ) -> list[Inconsistency]:
        """Checked here rather than left to the solver: save calls this, so without
        it a network stores and then cannot be solved."""
        holder = type(component)
        # ``set_parameter`` settles capability when a curve is written, but the
        # restore and import paths trust what was validated when the network was
        # written. Only a framework's own model is asked: a plain ``ComponentModel``
        # cannot say what any attribute takes, so a stored network that degraded to
        # one must still load.
        if holder is not ComponentModel and not holder.can_hold_curve(parameter.attribute):
            return [
                _build_problem(
                    key,
                    parameter,
                    f"holds {parameter.attribute!r} as a curve, but that attribute is not "
                    "curve-capable for this component",
                )
            ]
        found: list[Inconsistency | None] = []
        framework = self._find_framework()
        if framework is not None and framework.has_curve_start_rule:
            found.append(NetworkModel._find_curve_start_problem(key, parameter))
        if holder.has_one_sign_rule(parameter.attribute):
            found.append(NetworkModel._find_curve_sign_problem(key, parameter))
        nominal = holder.find_scaling_capacity(parameter.attribute)
        if nominal is not None:
            if holder.has_curve_reach_rule:
                found.append(NetworkModel._find_curve_reach_problem(key, parameter, nominal))
            found += [
                NetworkModel._find_free_curve_capacity(key, component, parameter, nominal),
                NetworkModel._find_unusable_curve_capacity(key, component, parameter, nominal),
            ]
        return [problem for problem in found if problem is not None]

    @staticmethod
    def _find_curve_start_problem(key: ComponentKey, parameter: Parameter) -> Inconsistency | None:
        """Above zero, not away from zero. PyPSA's own test is ``> 0``, and this
        mirrors it.

        A curve that begins above zero bounds its x from below without saying so,
        which is what ``p_min_pu`` and ``p_nom_min`` are for. A curve that begins
        below zero bounds nothing, and the component may genuinely run that far:
        a link with ``p_min_pu`` of -1 flows both ways, and its curve spans the
        range it can reach. Refusing one would refuse a model PyPSA builds and
        solves.

        PyPSA's message reads "curves must start at 0", which invites tightening
        this to ``!= 0``. Its code does not say that.
        """
        if not (parameter.x_values.size and parameter.x_values[0] > 0):
            return None
        return _build_problem(
            key,
            parameter,
            f"holds {parameter.attribute!r} as a curve that must start at 0; its first "
            f"breakpoint is {parameter.x_values[0]}",
        )

    @staticmethod
    def _find_curve_sign_problem(key: ComponentKey, parameter: Parameter) -> Inconsistency | None:
        """A conversion curve turns an input into an output, so one crossing zero
        would run the component backwards partway along its own range. The
        framework has no formulation for that.

        Zero itself sits on both sides, so a curve touching it crosses nothing.
        """
        if not ((parameter.values > 0).any() and (parameter.values < 0).any()):
            return None
        return _build_problem(
            key,
            parameter,
            f"holds {parameter.attribute!r} as a curve whose values must all keep one "
            f"sign; they are {parameter.values.tolist()}",
        )

    @staticmethod
    def _find_curve_reach_problem(
        key: ComponentKey, parameter: Parameter, nominal: str
    ) -> Inconsistency | None:
        """A per-unit axis runs from none of the capacity to all of it, so a
        curve stopping short caps the component below ``nominal`` without saying
        so. Running past 1 caps nothing, so only the short curve is refused.
        """
        if not (parameter.x_values.size and parameter.x_values[-1] < 1):
            return None
        return _build_problem(
            key,
            parameter,
            f"holds {parameter.attribute!r} as a curve along a fraction of {nominal!r}, "
            f"so its breakpoints must reach 1; the last is {parameter.x_values[-1]}",
        )

    @staticmethod
    def _find_free_curve_capacity(
        key: ComponentKey, component: ComponentModel, parameter: Parameter, nominal: str
    ) -> Inconsistency | None:
        # Both places the switch can be held are read: as a constant parameter, which
        # clears the field, and as the field itself, which find_value cannot see because
        # a bool is not a number.
        switch = type(component).curve_capacity_switches.get(nominal)
        if switch is None or not (
            component.find_value(switch) or getattr(component, switch, False)
        ):
            return None
        return _build_problem(
            key,
            parameter,
            f"holds {parameter.attribute!r} as a curve, which is scaled by {nominal!r}, "
            f"so {nominal!r} must be fixed",
        )

    @staticmethod
    def _find_unusable_curve_capacity(
        key: ComponentKey, component: ComponentModel, parameter: Parameter, nominal: str
    ) -> Inconsistency | None:
        # The value in force, not the field: a constant lives in the explicit
        # parameter slot with its field cleared, so the field reads None for a
        # capacity that is there.
        capacity = component.find_value(nominal)
        if isinstance(capacity, (int, float)) and math.isfinite(capacity) and capacity > 0:
            return None
        return _build_problem(
            key,
            parameter,
            f"holds {parameter.attribute!r} as a curve, which is scaled by {nominal!r}, "
            f"so {nominal!r} must be a positive finite number; it is {capacity!r}",
        )

    def list_component_parameters(self, key: ComponentKey) -> list[Parameter]:
        """All parameters attached to a component, in attribute order.

        A read-only view; a series is attached and removed on the component
        itself (``component.set_parameter`` / ``component.attribute = [...]``),
        not through the network.
        """
        component = self._components.get(key)
        if component is None:
            return []
        return list(component.parameters)

    def find_value(
        self,
        key: ComponentKey,
        attribute: str,
    ) -> float | FloatArray | None:
        """The value in force for a component attribute.

        In order: the component's series, then its static scalar. ``None`` when
        the component is absent, holds neither, or holds a curve - a curve has
        no value in force until a solve chooses one.
        """
        component = self._components.get(key)
        if component is None:
            return None
        # Read under the spelling the component actually holds: a caller asking in
        # another case would otherwise find nothing held and be answered with None.
        held_as = self._find_held_spelling(attribute, component.list_attribute_names())
        return None if held_as is None else component.find_value(held_as)

    @staticmethod
    def _find_held_spelling(attribute: str, held: list[str]) -> str | None:
        wanted = attribute.lower()
        return next((name for name in held if name.lower() == wanted), None)

    def remove_if_present(self, key: ComponentKey) -> ComponentModel | None:
        """Remove an attached component from the network if present.

        Returns None if the component is not present, otherwise the removed
        component. Any parameters attached to it are removed with it - they ride
        on the component, so orphaning is structurally impossible.
        """
        removed = self._components.pop(key, None)
        if removed is not None:
            removed._is_attached = False
            self.clear_results()
        return removed

    @overload
    def list_components(self, component_type: str | ComponentType) -> list[ComponentModel]: ...

    @overload
    def list_components(
        self, component_type: type[ComponentModelType]
    ) -> list[ComponentModelType]: ...

    def list_components(
        self, component_type: str | ComponentType | type[ComponentModel]
    ) -> list[Any]:
        """All components of one type, in insertion order.

        The type may be a type name, a ComponentType, or a component class. A
        ComponentType whose framework does not match this network's yields an
        empty list; the class form matches on ``isinstance``, so a component
        stored as a plain ComponentModel is not one of them.
        """
        if isinstance(component_type, type):
            return self._list_components_of_class(component_type)
        return self._list_components_of_type_name(component_type)

    def _list_components_of_class(
        self, component_class: type[ComponentModelType]
    ) -> list[ComponentModelType]:
        self.validate_component_type(get_component_type_name(component_class))
        return [c for c in self._components.values() if isinstance(c, component_class)]

    def validate_component_type(self, type_name: str) -> None:
        """A no-op when the framework isn't registered or is registered as unsupported,
        so a network with nothing to validate against stays usable."""
        if Framework.is_registered(self.framework_name):
            framework = self.framework
            if not isinstance(framework, ComponentModelFramework):
                framework.get_component_type(type_name)

    def _list_components_of_type_name(
        self, component_type: str | ComponentType
    ) -> list[ComponentModel]:
        """A ComponentType whose framework_name doesn't match this network's framework
        (normalised-name comparison) yields an empty list — it isn't a valid type here."""
        if isinstance(component_type, ComponentType):
            if not Framework.is_owned_by_framework(component_type, self.framework_name):
                return []
            return self._list_components_of_normalised_type(component_type.name)
        if isinstance(component_type, str):
            return self._list_components_of_normalised_type(component_type)
        raise TypeError(f"component type must be str or ComponentType, not {component_type!r}")

    def _list_components_of_normalised_type(self, type_name: str) -> list[ComponentModel]:
        type_label = "component type"
        normalised_type = NamedModel.normalise_name(type_name, type_label)
        return [
            c
            for c in self._components.values()
            if NamedModel.normalise_name(c.component_type, type_label) == normalised_type
        ]


class _AwaitedSeries(NamedTuple):
    length: int
    body: dict[str, Any]
    """The serialized parameter less its component identity and its length."""


class NetworkAwaitingSeries:
    """A network parsed from a document that ``NetworkModel.serialize_with_series_lengths``
    wrote, whose series take their values in parts. Each part's arrays are copied into the
    network as they arrive, so a reader need not hold every value beside the network's copy."""

    def __init__(
        self, network: NetworkModel, awaited: dict[SeriesIdentity, _AwaitedSeries]
    ) -> None:
        self._network = network
        self._awaited = awaited
        self._added: set[SeriesIdentity] = set()

    @classmethod
    def parse(cls, document: Mapping[str, Any]) -> NetworkAwaitingSeries:
        """Raises ValidationError, as ``NetworkModel.model_validate`` does, for a document
        no network can be read from."""
        parameters = document.get("parameters")
        if not isinstance(parameters, (list, tuple)):
            return cls(NetworkModel.model_validate(document), {})
        inline = [parameter for parameter in parameters if not _is_held_apart(parameter)]
        network = NetworkModel.model_validate({**document, "parameters": inline})
        awaited: dict[SeriesIdentity, _AwaitedSeries] = {}
        with _validate_as_the_model_does():
            for parameter in parameters:
                if _is_held_apart(parameter):
                    _add_awaited_series(awaited, parameter)
        return cls(network, awaited)

    def add_series_values(self, series_values: Mapping[SeriesIdentity, FloatArray]) -> None:
        """A series the document does not hold apart is left out. Raises
        SeriesLengthMismatchError for one that holds another count, and ValidationError, as
        ``NetworkModel.model_validate`` does, for one the network cannot take or that an
        earlier call added."""
        for identity, values in series_values.items():
            if identity in self._added:
                with _validate_as_the_model_does():
                    raise _build_duplicate(identity)
            awaited = self._awaited.pop(identity, None)
            if awaited is None:
                continue
            if values.size != awaited.length:
                raise _build_length_mismatch(identity, values.size, awaited.length)
            with _validate_as_the_model_does():
                self._add_series_parameter(identity, {**awaited.body, "values": values})
            self._added.add(identity)

    def _add_series_parameter(self, identity: SeriesIdentity, body: Mapping[str, Any]) -> None:
        key = ComponentKey(name=identity.component_name, component_type=identity.component_type)
        component = self._network.find_component(key)
        if component is None:
            raise ValueError(
                f"no component {key.name!r} of type {key.component_type!r} to attach a parameter to"
            )
        component.add_serialized_parameter(body)

    def build_network(self) -> NetworkModel:
        """Raises SeriesLengthMismatchError for a series no part held."""
        missing = next(iter(self._awaited.items()), None)
        if missing is not None:
            identity, awaited = missing
            raise _build_length_mismatch(identity, 0, awaited.length)
        network = self._network
        if network.status is NetworkStatus.NOT_RUN and not network.metadata:
            # The model's validator dropped the outputs before these series arrived.
            network._drop_every_output()
        return network


@contextmanager
def _validate_as_the_model_does() -> Iterator[None]:
    """A ValueError as the ValidationError the model's own validator makes of it, so a
    caller that reads an unreadable document as corrupt still does."""
    try:
        yield
    except ValidationError:
        raise
    except ValueError as refused:
        raise ValidationError.from_exception_data(
            NetworkModel.__name__,
            [
                InitErrorDetails(
                    type="value_error", loc=("parameters",), input=None, ctx={"error": refused}
                )
            ],
        ) from refused


def _is_held_apart(parameter: object) -> bool:
    """An entry that is not a mapping stays in the document, for the model to refuse."""
    return isinstance(parameter, Mapping) and _LENGTH in parameter


def _add_awaited_series(
    awaited: dict[SeriesIdentity, _AwaitedSeries], parameter: Mapping[str, Any]
) -> None:
    identity = SeriesIdentity(
        str(parameter.get("component_type", "")),
        str(parameter.get("component_name", "")),
        str(parameter.get("attribute", "")),
    )
    if identity in awaited:
        raise _build_duplicate(identity)
    identity_keys = ("component_type", "component_name", _LENGTH)
    body = {key: value for key, value in parameter.items() if key not in identity_keys}
    awaited[identity] = _AwaitedSeries(int(parameter[_LENGTH]), body)


def _build_duplicate(identity: SeriesIdentity) -> ValueError:
    return ValueError(
        f"duplicate parameter for attribute {identity.attribute!r} on component "
        f"{identity.component_name!r}"
    )


def _build_length_mismatch(
    identity: SeriesIdentity, found: int, length: int
) -> SeriesLengthMismatchError:
    return SeriesLengthMismatchError(
        f"series {identity.attribute!r} of {identity.component_type} "
        f"{identity.component_name!r} holds {found} value(s), and the document says {length}"
    )


def document_without_results(document: Mapping[str, Any]) -> dict[str, Any]:
    """A stored network document with the last solve's outputs taken out.

    What ``NetworkModel.clear_results`` does, for a caller that holds the stored JSON
    and never builds the model. Each kept parameter, and each component that holds no
    output, is the document's own dict, not a copy.
    """
    framework = _framework_of(document)
    cleared = {
        **document,
        "parameters": _parameters_without_outputs(framework, document),
        "metadata": {},
        "status": NetworkStatus.NOT_RUN.value,
    }
    if "components" in document:
        cleared["components"] = _components_without_outputs(framework, document["components"])
    return cleared


def list_parameters_without_results(document: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """Each parameter of a stored document that is not an output, which is what
    ``document_without_results`` puts under ``parameters``, for a caller that reads the
    parameters and none of the components."""
    return _parameters_without_outputs(_framework_of(document), document)


def build_results_only_document(document: Mapping[str, Any]) -> dict[str, Any]:
    """A stored network document whose parameters are only the last solve's outputs.

    Its components are kept whole, so every output still names a component it holds. On a
    framework this deployment does not register it holds no parameter, as
    ``document_without_results`` then keeps every one.
    """
    return {**document, "parameters": list_output_parameters(document)}


def build_document_with_constraints(
    document: Mapping[str, Any], constraints: Sequence[CustomConstraint]
) -> dict[str, Any]:
    """Raises ValueError for a name held twice."""
    return {
        **document,
        "constraints": _serialize_constraint_list(normalise_constraints(constraints)),
    }


def _serialize_constraint_list(constraints: Sequence[CustomConstraint]) -> list[dict[str, Any]]:
    return [constraint.model_dump() for constraint in constraints]


_LENGTH = "length"

STORAGE_TAGS = ("form", _LENGTH)
"""What a warehouse adds to a parameter it stores (``NetworkDocument.document``), which a
``Parameter`` refuses as an extra field."""


def _build_component_without_series(component: ComponentModel) -> ComponentModel:
    # ``ComponentModel``'s own copy, never the subclass's: a PyPSA ``Link`` checks its
    # extra attributes on a copy and refuses a series the framework declares nowhere,
    # which the loop below is about to remove. A parse drops the series first too.
    copied: ComponentModel = ComponentModel.model_copy(component)
    for attribute in component.list_series_attributes():
        copied.remove_parameter(attribute)
    return copied


def parse_network_without_series(document: Mapping[str, Any]) -> NetworkModel:
    """A stored network document as a model holding every component and its static values
    but none of its per-timestep series, so no series is read to build it."""
    return NetworkModel.model_validate(
        {
            **document,
            "parameters": [
                {key: value for key, value in parameter.items() if key not in STORAGE_TAGS}
                for parameter in _parameters_of(document)
                if parameter.get("value_kind") in (ValueKind.CONSTANT, ValueKind.CURVE)
            ],
        }
    )


def _parameters_without_outputs(
    framework: Framework | None, document: Mapping[str, Any]
) -> list[Mapping[str, Any]]:
    """Each kept entry is the caller's own dict, not a copy of it."""
    return [
        parameter
        for parameter in _parameters_of(document)
        if not _names_an_output(framework, parameter)
    ]


def load_component(framework: Framework, raw: dict[str, Any]) -> ComponentModel:
    """Loading is lenient where building is strict: a part the framework does not declare
    loads as a generic component, so the rest of the network stays typed and the part is
    kept on the next save."""
    try:
        return framework.build_component(raw)
    except ValidationError as refusal:
        undeclared = [error for error in refusal.errors() if error["type"] in _UNDECLARED]
        if len(undeclared) != len(refusal.errors()):
            raise
        # A declared output is not an undeclared attribute: a solved document holding
        # one in a component body is still an error.
        declared = framework.find_component_type(str(raw.get("component_type", "")))
        if declared is not None and any(
            error["type"] == "extra_forbidden"
            and declared.is_output_attribute(str(error["loc"][-1]))
            for error in undeclared
        ):
            raise
    attributes = sorted(
        str(error["loc"][-1]) for error in undeclared if error["type"] == "extra_forbidden"
    )
    where = f" attribute {', '.join(repr(a) for a in attributes)}" if attributes else ""
    warnings.warn(
        f"{framework.name} does not declare{where} of {raw.get('component_type')!r} component "
        f"{raw.get('name')!r}, so it is loaded as a generic component",
        UndeclaredComponentWarning,
        stacklevel=2,
    )
    return ComponentModel(**raw)


_UNDECLARED = frozenset({"union_tag_invalid", "extra_forbidden"})


def _raw_components_without_outputs(framework: Framework, raw: Any) -> Any:
    """The entries are still the document's own mappings here, and one of them may be a
    ``ComponentModel`` a caller passed in, which carries no output to strip."""
    if not isinstance(raw, (list, tuple)):
        return raw
    bodies = [entry for entry in raw if isinstance(entry, Mapping)]
    outputs = _build_output_attributes_by_type(framework, bodies)
    return [
        _component_without_outputs(entry, outputs) if isinstance(entry, Mapping) else entry
        for entry in raw
    ]


def _components_without_outputs(
    framework: Framework | None, components: Any
) -> list[Mapping[str, Any]]:
    """A generic component holds an output as a plain key in its own body, which the
    document's parameters list does not name at all.

    Each type is asked about an attribute name once, rather than once for each component
    that holds it.
    """
    if framework is None:
        return list(components)
    held = list(components)
    outputs = _build_output_attributes_by_type(framework, held)
    return [_component_without_outputs(component, outputs) for component in held]


def _build_output_attributes_by_type(
    framework: Framework, components: Iterable[Mapping[str, Any]]
) -> dict[str, frozenset[str]]:
    """Which attribute names are outputs, for each type the components name. A type the
    framework does not declare answers none, so its components are kept whole."""
    named: dict[str, set[str]] = {}
    for component in components:
        named.setdefault(str(component.get("component_type", "")), set()).update(component)
    built: dict[str, frozenset[str]] = {}
    for type_name, attributes in named.items():
        declared = framework.find_component_type(type_name)
        built[type_name] = (
            frozenset()
            if declared is None
            else frozenset(
                attribute for attribute in attributes if declared.is_output_attribute(attribute)
            )
        )
    return built


def _component_without_outputs(
    component: Mapping[str, Any], outputs_by_type: Mapping[str, frozenset[str]]
) -> Mapping[str, Any]:
    outputs = outputs_by_type[str(component.get("component_type", ""))]
    if not outputs or component.keys().isdisjoint(outputs):
        return component
    return {attribute: value for attribute, value in component.items() if attribute not in outputs}


def _parameters_of(document: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """This helper is the only boundary the field meets: the caller holds raw JSON, and
    no pydantic model has read it. ``NetworkModel._add_parameters`` holds the same
    boundary for a document a model does read."""
    if "parameters" not in document:
        return []
    entries = document["parameters"]
    if not isinstance(entries, (list, tuple)):
        raise MalformedParameterError(
            f"the parameters field must be a list or a tuple, and it is a {type(entries).__name__}"
        )
    for entry in entries:
        if not isinstance(entry, Mapping):
            raise MalformedParameterError(
                f"a parameter entry must be a mapping, and {entry!r} is a {type(entry).__name__}"
            )
        _refuse_a_parameter_without_its_identity(entry)
    return list(entries)


def _refuse_a_parameter_without_its_identity(entry: Mapping[str, Any]) -> None:
    """The two keys ``NetworkModel._add_parameters`` requires, and no more: the
    component checks the rest when a model reads the document."""
    for key in ("component_type", "component_name"):
        if key not in entry:
            raise MalformedParameterError(f"a parameter entry is missing {key!r}")


def list_output_parameters(document: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """The parameter entries of a stored network document that name an output.

    The complement of what ``document_without_results`` keeps. Each entry is the
    document's own dict, not a copy of it.
    """
    framework = _framework_of(document)
    return [
        parameter
        for parameter in _parameters_of(document)
        if _names_an_output(framework, parameter)
    ]


def list_input_parameters(document: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """What ``document_without_results`` keeps of the parameters. Each entry is the
    document's own dict."""
    return _parameters_without_outputs(_framework_of(document), document)


def list_component_keys(document: Mapping[str, Any]) -> set[tuple[str, str]]:
    """The component type and name of every component a stored network document holds.

    ``NetworkModel._add_parameters`` raises on a parameter naming a component the
    document has not got, so a caller merging parameters from a second document has to
    check them against this first.
    """
    return {
        (str(component.get("component_type", "")), str(component.get("name", "")))
        for component in document.get("components") or []
    }


def build_component_page_document(
    document: Mapping[str, Any], page: ComponentKeyPage
) -> dict[str, Any]:
    """The stored document with only the components ``page`` names, in its order, and
    their parameter entries."""
    held = set(page.keys)
    stored = {
        ComponentKey(str(component.get("name", "")), str(component.get("component_type", ""))): (
            component
        )
        for component in document.get("components") or []
    }
    return {
        **document,
        "components": [stored[key] for key in page.keys],
        "parameters": [
            parameter
            for parameter in _parameters_of(document)
            if ComponentKey(str(parameter["component_name"]), str(parameter["component_type"]))
            in held
        ],
    }


def build_column_document(
    document: Mapping[str, Any], columns: ColumnSelection
) -> tuple[dict[str, Any], int]:
    """The stored document with only the components and attributes ``columns`` keeps, and
    their parameter entries, and how many components it kept."""
    kept: list[dict[str, Any]] = []
    for component in document.get("components") or []:
        found = columns.find_type_columns(str(component.get("component_type", "")))
        if found is not None:
            kept.append(
                {
                    field: value
                    for field, value in component.items()
                    if field in ComponentKey._fields or found.is_attribute_selected(field)
                }
            )
    kept.sort(key=lambda component: ComponentKey(component["name"], component["component_type"]))
    parameters = []
    for parameter in _parameters_of(document):
        found = columns.find_type_columns(str(parameter["component_type"]))
        if found is not None and found.is_attribute_selected(str(parameter["attribute"])):
            parameters.append(parameter)
    return {**document, "components": kept, "parameters": parameters}, len(kept)


def _framework_of(document: Mapping[str, Any]) -> Framework | None:
    """None when this deployment registers no such framework, which is what
    ``NetworkModel.find_component_type`` answers in the same case."""
    name = str(document.get("framework_name", ""))
    return Framework.get(name) if Framework.is_registered(name) else None


def _names_an_output(framework: Framework | None, parameter: Mapping[str, Any]) -> bool:
    if framework is None:
        return False
    component_type = framework.find_component_type(str(parameter.get("component_type", "")))
    if component_type is None:
        return False
    return component_type.is_output_attribute(str(parameter.get("attribute", "")))


class NetworkMetadata(BaseModel):
    """A stored network's identity, read without validating the rest of the document.

    ``extra="ignore"`` on purpose, against the convention its siblings follow: the
    whole point is to read three fields out of a document whose components and
    parameters this class must not judge. A listing reports a key and a framework,
    and validating them in full lets one network stored in a shape the current model
    refuses hide every readable network in the same project.
    """

    model_config = ConfigDict(frozen=True, extra="ignore")

    name: str
    project_name: str
    framework_name: str

    @property
    def network_key(self) -> NetworkKey:
        return NetworkKey(project=self.project_name, name=self.name)


class NetworkRecord(BaseModel):
    """A stored network's record-level facts, read at one version.

    ``created_at`` belongs to the record, not to a version: an adapter that keeps no
    history still has to report when the network was first written, and must not
    restamp it on every save.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    key: NetworkKey
    framework_name: str
    created_at: datetime
    """When the record was first written. Never moves."""

    metadata: dict[str, MetadataValue]
    """What the solve that produced this version left, keyed by the solver's own
    attribute names, and empty for a version no solve produced. Read at
    ``version_id``, like ``version`` and unlike ``created_at``: reading an older
    version reports that version's numbers, not the current one's."""

    version: VersionInfo
    """The version this record was read at. Carries the status."""

    timesteps: tuple[str, ...] = ()
    """The axis a per-timestep series is written against, so a caller sees how long one
    has to be without reading the network's values."""

    description: str = ""

    constraints: tuple[CustomConstraint, ...] = ()

    derived_values: tuple[DerivedValue, ...] = ()

    component_counts: dict[str, int] = Field(default_factory=dict)
    """Keyed by ``component_type`` as stored, whose casing an importer chooses, so two
    keys can name one declared type."""


def build_version_revision(record: NetworkRecord) -> str:
    """What every conditional read, and every stored answer, of one version digests about
    that version.

    The version id alone is not enough. A network deleted and created again under a name it
    held before starts its versions from 1, so a digest of the network before it would still
    match; ``created_at`` never moves and tells the two apart. The status moves without the
    version id on a backend that keeps no history, and what a version answers moves with the
    status.
    """
    parts = [
        str(record.version.version_id),
        record.created_at.isoformat(),
        record.version.status.value,
    ]
    return "sha256:" + hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()


class NetworkOrder(StrEnum):
    NAME = "name"
    NAME_DESCENDING = "-name"
    PROJECT = "project"
    PROJECT_DESCENDING = "-project"
    LAST_UPDATED_LAST = "updated_at"
    LAST_UPDATED_FIRST = "-updated_at"


class NetworkSummary(BaseModel):
    """What a listing shows of a network at its current version: no time axis, metadata
    or constraints."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    key: NetworkKey
    framework_name: str
    created_at: datetime
    updated_at: datetime
    """When the current version was recorded."""

    version_id: VersionId
    status: NetworkStatus
    """The current version's, as on ``VersionInfo``."""

    component_counts: dict[str, int]
    """Keyed by ``component_type`` as stored, as on ``NetworkRecord``."""

    snapshot_count: int


class NetworkSummaryPage(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    items: tuple[NetworkSummary, ...]
    total: int
    """Every network, not only the ones in ``items``."""


class NetworkVersion(BaseModel):
    """One stored version of a network, with the version it was read at, so a caller
    needing both does not follow the read with a history lookup."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    network: NetworkModel
    version: VersionInfo


@dataclass(frozen=True)
class NetworkDocument:
    record: NetworkRecord
    document: Mapping[str, Any]
    """As stored: a solve's outputs are still in it, and a series held apart from it
    carries its ``form`` and ``length`` tags in place of its values."""

    series: tuple[HeldSeries, ...]
    """The input series the version holds, as ``SeriesIndex.series`` lists them."""

    component_total: int | None = None
    """Read with a ``ComponentSelection``, the document holds the selection's components alone,
    and this counts every component the selection matched before its offset and limit."""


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


def _holds_a_cost(component: ComponentModel, attribute: str) -> bool:
    """Reads the parameter first, because ``find_value`` answers None for a curve."""
    if (parameter := component.find_parameter(attribute)) is not None:
        return bool(np.any(parameter.values != 0.0))
    value = component.find_value(attribute)
    return value is not None and value != 0.0


def _serialize_component_parameters(
    component: ComponentModel, info: SerializationInfo
) -> list[dict[str, Any]]:
    if info.context is _SERIES_AS_LENGTHS:
        return [_serialize_series_as_length(parameter) for parameter in component.parameters]
    return component.serialize_parameters(info.mode)


def _serialize_series_as_length(parameter: Parameter) -> dict[str, Any]:
    if parameter.value_kind is not ValueKind.SERIES:
        serialized: dict[str, Any] = parameter.model_dump(mode="json")
        return serialized
    return {"attribute": parameter.attribute, _LENGTH: parameter.values.size}


def _build_parameter_header(key: ComponentKey, parameter: Parameter) -> bytes:
    """The counts keep the boundary between one parameter's numbers and the next."""
    named = (key.component_type, key.name, parameter.attribute, parameter.value_kind.value)
    return json.dumps([*named, parameter.x_values.size, parameter.values.size]).encode()


def _check_objective(value: MetadataValue) -> MetadataValue:
    # bool is refused before the number test, because True is an int.
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"network metadata {OBJECTIVE!r} must be a number, not {value!r}")
    return value
