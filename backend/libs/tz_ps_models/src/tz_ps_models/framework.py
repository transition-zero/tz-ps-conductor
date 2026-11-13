from __future__ import annotations

import hashlib
import json
import warnings
from abc import abstractmethod
from collections.abc import Callable, Mapping, Sequence
from functools import cached_property
from typing import TYPE_CHECKING, Any, Protocol, runtime_checkable

from tz_ps_models.carried import CarriedItem
from tz_ps_models.component import NOT_ATTRIBUTES, ComponentModel, ComponentType, StandardType
from tz_ps_models.constraints import (
    ConstraintProblem,
    ConstraintVocabulary,
    CustomConstraint,
    QuantityMatchCount,
    list_syntax_problems,
)
from tz_ps_models.derived_values import DerivedValue, list_derived_syntax_problems
from tz_ps_models.errors import (
    Inconsistency,
    UnknownComponentTypeError,
    UnknownFrameworkError,
    UnknownMethodError,
    UnsupportedFrameworkWarning,
)
from tz_ps_models.parameter import Parameter, ParameterType, SeriesSupport, ValueKind
from tz_ps_models.run_method import MethodPrecondition, RunMethod
from tz_ps_models.solve_options import SolveOptions
from tz_ps_models.types import NamedModel
from tz_ps_models.values import is_series_value

if TYPE_CHECKING:
    from tz_ps_expressions import ValueLookup

    from tz_ps_models.network import NetworkModel


_frameworks: dict[str, Framework] = {}
_NAME_KEY = "name"
_discover: Callable[[], None] | None = None


def _discover_if_set() -> None:
    if _discover is not None:
        _discover()


@runtime_checkable
class Framework(Protocol):
    """
    Framework Model representing a modelling framework
    """

    @classmethod
    def _normalise_name(cls, framework_name: str) -> str:
        """Tidy a framework model name (strip surrounding whitespace and lowercase)."""
        return NamedModel.normalise_name(framework_name, "framework name")

    @classmethod
    def set_discovery(cls, discover: Callable[[], None] | None) -> None:
        """Set what fills the registry before each read, or None to read it as it is.

        Every read calls it, so after its first run it must return at once. It must also
        allow a read made while it runs, from a framework it is loading: that call has
        to return rather than start again. ``register`` does not call it, because the
        discovery itself registers.
        """
        global _discover
        _discover = discover

    @classmethod
    def register(cls, framework: Framework) -> Framework:
        """
        Register a framework model into the framework registry.
        :param framework: the framework to be registered. Note the name must be non-empty.
        :return: existing framework model if already registered or the passed framework model
        """
        if not isinstance(framework, Framework):
            raise TypeError(f"Expected framework to be a Framework, not {type(framework)}")

        normalised_name = cls._normalise_name(framework.name)
        if normalised_name in _frameworks:
            return _frameworks[normalised_name]

        _frameworks[normalised_name] = framework
        return framework

    @classmethod
    def register_unsupported(cls, name: str) -> Framework:
        """Register a generic framework under ``name``, for one Composer does not support.

        A registered name is answered as it stands, without a warning.
        """
        if cls.is_registered(name):
            return cls.get(name)
        warnings.warn(
            f"framework {name!r} is not supported by Composer: its networks hold generic "
            "components, with no kind or capability checks",
            UnsupportedFrameworkWarning,
            stacklevel=2,
        )
        return cls.register(UnsupportedFramework(name))

    @classmethod
    def list_framework_names(cls) -> list[str]:
        """Gets a list of framework names currently registered"""
        _discover_if_set()
        return [fw.name for fw in _frameworks.values()]

    @classmethod
    def get(cls, framework_name: str) -> Framework:
        """
        Get a framework model from the framework registry.
        :param framework_name:
        :return:
        """
        _discover_if_set()
        normalised_name = cls._find_normalised_name(framework_name)
        if normalised_name is None or normalised_name not in _frameworks:
            registered = ", ".join(fw.name for fw in _frameworks.values()) or "none"
            raise UnknownFrameworkError(
                f"framework {framework_name!r} not registered; registered: {registered}"
            )
        return _frameworks[normalised_name]

    @classmethod
    def _find_normalised_name(cls, framework_name: str) -> str | None:
        """None for a name that is empty once normalised. A lookup answers "not registered"
        for one rather than raising a bare ValueError a transport cannot map."""
        try:
            return cls._normalise_name(framework_name)
        except ValueError:
            return None

    @classmethod
    def list_frameworks(cls) -> list[Framework]:
        """Gets a list of framework models currently registered"""
        _discover_if_set()
        return [*_frameworks.values()]

    @classmethod
    def is_registered(cls, framework_name: str) -> bool:
        """Check if a framework is registered."""
        _discover_if_set()
        return cls._find_normalised_name(framework_name) in _frameworks

    @classmethod
    def validate_framework_name(cls, framework_name: str) -> None:
        """Raise UnknownFrameworkError unless this deployment registers the framework."""
        cls.get(framework_name)

    @property
    @abstractmethod
    def name(self) -> str:
        raise NotImplementedError("`name` property is not implemented")

    @property
    def normalised_name(self) -> str:
        """Returns a normalised name of the framework"""
        return self._normalise_name(self.name)

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        """Gets a tuple of component types supported by this framework"""
        return ()

    @property
    def version(self) -> str | None:
        return None

    @property
    def solve_options(self) -> SolveOptions:
        """The options a solve of this framework's networks takes, as the framework
        declares them. A choice that depends on the machine, such as the installed
        solvers, is narrowed by the solver, not here."""
        return SolveOptions()

    @property
    def methods(self) -> tuple[RunMethod, ...]:
        """The methods a run of this framework's networks may take. The first is the
        default method, which a run naming none takes, and its options are
        ``solve_options``."""
        return (
            RunMethod(
                name="solve",
                label="Solve",
                description="Solves the network.",
                options=self.solve_options,
            ),
        )

    @property
    def default_method(self) -> str:
        return self.methods[0].name

    def find_method(self, name: str) -> RunMethod | None:
        return next((method for method in self.methods if method.name == name), None)

    def get_method(self, name: str) -> RunMethod:
        found = self.find_method(name)
        if found is None:
            declared = ", ".join(method.name for method in self.methods)
            raise UnknownMethodError(
                f"{self.name} declares no method {name!r}; it declares: {declared}"
            )
        return found

    def is_precondition_met(self, precondition: MethodPrecondition, model: NetworkModel) -> bool:
        """Whether ``model`` meets a precondition its components answer: every kind but
        ``has_results``, which the version's metadata answers. ``model`` is loaded
        without its series values, so an implementer must read none. A kind the
        framework does not check is not met, so a method declaring it is refused."""
        return False

    @property
    def revision(self) -> str:
        """A digest of everything the framework describes, so a cache keyed on it goes
        stale exactly when a description served from it would change."""
        described = {
            "name": self.name,
            "version": self.version,
            "component_types": [
                component_type.model_dump(mode="json") for component_type in self.component_types
            ],
            "solve_options": self.solve_options.model_dump(mode="json"),
            "methods": [method.model_dump(mode="json") for method in self.methods],
            "supports_constraints": self.supports_constraints,
            "constraint_vocabulary": self.constraint_vocabulary.model_dump(mode="json"),
            "measure_keys": self.measure_keys,
            "standard_types": {
                component_type.name: [
                    standard_type.model_dump(mode="json")
                    for standard_type in self.list_standard_types(component_type.name)
                ]
                for component_type in self.component_types
            },
        }
        encoded = json.dumps(described, sort_keys=True, separators=(",", ":"))
        return "sha256:" + hashlib.sha256(encoded.encode("utf-8")).hexdigest()

    def list_standard_types(self, component_type: str) -> tuple[StandardType, ...]:
        """The catalogue the framework ships for ``component_type``, in name order, and
        empty for a type with none. Raises UnknownComponentTypeError for a type the
        framework does not declare."""
        self.get_component_type(component_type)
        return ()

    def list_network_problems(self, model: NetworkModel) -> list[Inconsistency]:
        """Every problem of the network as a whole, each located at a component attribute;
        a problem of a component as a whole is located at its ``name``.

        ``validate_values`` calls it in every save and catches nothing, so it must not
        raise for any network the framework can describe, whatever value kind a generic
        component holds.
        """
        return []

    def list_solve_problems(self, model: NetworkModel) -> list[str]:
        """Every reason the network cannot be solved as it stands, which refuses a run before
        it starts and never a save. The runner calls it before it submits, so it must not
        raise for any network the framework can describe."""
        return []

    @property
    def snapshot_weighting_names(self) -> tuple[str, ...]:
        """The snapshot weightings a network of this framework holds. A network of a
        framework that declares none takes none."""
        return ()

    @property
    def energy_weighting_name(self) -> str | None:
        """The snapshot weighting that counts energy, which a derived value's
        ``capacity_factor``, ``curtailment`` and ``total_timestep_weight`` read. It must
        be one of ``snapshot_weighting_names``, or None to count each snapshot 1."""
        return None

    @property
    def supports_constraints(self) -> bool:
        """Whether a network of this framework may hold custom constraints. A network
        holding any is refused at save while this is False."""
        return False

    @property
    def constraint_vocabulary(self) -> ConstraintVocabulary:
        """The quantities a constraint may name and the filter keys each takes, which a
        client offers as completions. Empty for a framework that publishes none."""
        return ConstraintVocabulary()

    @property
    def measure_keys(self) -> Mapping[str, tuple[str, ...]]:
        """The keys a run's measures may be grouped and filtered by besides a component's
        type and name, each with the component fields it reads, the first one a component
        holds. By default each filter key of ``constraint_vocabulary`` but ``name``, read
        from the field of its own name."""
        return {key: (key,) for key in self.constraint_vocabulary.filter_keys if key != _NAME_KEY}

    def check_constraints(
        self, network: NetworkModel, constraints: Sequence[CustomConstraint]
    ) -> list[ConstraintProblem]:
        """Every problem of ``constraints`` on ``network``, with no refusal raised, so a
        check that saves nothing can report them too. Called only while
        ``supports_constraints`` is True.

        An override adds the framework's own checks of names and filter keys to this
        one, which finds what the shared grammar refuses.
        """
        return list_syntax_problems(constraints)

    def list_derived_value_problems(
        self, network: NetworkModel, derived_values: Sequence[DerivedValue]
    ) -> list[ConstraintProblem]:
        """Every problem of ``derived_values`` on ``network``, with no refusal raised.

        An override adds the framework's own checks of names, kinds and shapes to this
        one, which finds what the shared grammar refuses and each measure the framework
        does not provide.
        """
        return list_derived_syntax_problems(derived_values, self.name)

    def find_value_lookup(self, network: NetworkModel) -> ValueLookup | None:
        """What a derived value's calculation reads of the framework and of ``network``, a
        model that may hold none of its series. None for a framework whose derived values
        cannot be calculated yet."""
        return None

    def count_constraint_matches(
        self, network: NetworkModel, constraints: Sequence[CustomConstraint]
    ) -> list[QuantityMatchCount]:
        """How many components of ``network`` each quantity matches, in the order the
        quantities are written, for each constraint ``check_constraints`` finds no error
        in. Called only while ``supports_constraints`` is True, and must not raise."""
        return []

    @abstractmethod
    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        """
        Make a component model using the framework's factory function
        :param data: raw component data as a dict
        :return: component model
        """
        raise NotImplementedError("`build_component` method is not implemented")

    def list_carried(self, model: NetworkModel) -> tuple[CarriedItem, ...]:
        """Every item the network keeps from its source file without modelling it, which a
        write puts back unchanged. Empty for a framework that keeps none."""
        return ()

    def build_added_component(
        self, model: NetworkModel, component: ComponentModel
    ) -> ComponentModel:
        """The component ``model`` holds when a caller adds ``component``, or replaces the
        component of the same key with it. A framework that gives each component an identity
        of its own sets it here: a replacement keeps the identity of the one it replaces, and
        a new identity raises the network's ``id_counters`` to the one it gave."""
        return component

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        """
        Import a network model into the framework registry.
        :param network: network to be imported via the framework's factory function
        :param name: the model's name in place of the one ``network`` holds. An
            implementer names the model with it before validating it, so a source with
            no name of its own imports.
        :return: NetworkModel of the network
        """
        raise NotImplementedError("`import_network` method is not implemented")

    def find_component_type(self, name: str) -> ComponentType | None:
        """The declared type whose name matches exactly, or None.

        Exact, unlike ``get_component_type``, which normalises first: this answers
        for a name read back off a stored network, where the spelling is the one that
        was written.
        """
        return self._types_by_exact_name.get(name)

    @cached_property
    def _types_by_exact_name(self) -> dict[str, ComponentType]:
        return {component_type.name: component_type for component_type in self.component_types}

    def get_component_type(self, type_name: str) -> ComponentType:
        """The ComponentType this framework declares for ``type_name``.

        Raises UnknownComponentTypeError if no declared component type matches
        (normalised-name comparison).
        """
        normalised_name = NamedModel.normalise_name(type_name, "component type")
        matching = next(
            (ct for ct in self.component_types if ct.normalised_name == normalised_name), None
        )
        if matching is None:
            raise UnknownComponentTypeError(
                f"Invalid component type {type_name} for {self.name} framework"
            )
        return matching

    @classmethod
    def is_owned_by_framework(cls, component_type: ComponentType, framework_name: str) -> bool:
        """Both names are normalised before they are compared.

        A classmethod rather than an instance method, so it works without a registered
        Framework to call it on: NetworkModel.list_components checks a
        ComponentType against a framework_name string that may name no registered
        framework.
        """
        return cls._normalise_name(component_type.framework_name) == cls._normalise_name(
            framework_name
        )

    def has_component_type(self, component_type: ComponentType) -> bool:
        """Whether component_type belongs to this framework (normalised-name comparison)."""
        return self.is_owned_by_framework(component_type, self.name)

    def list_parameter_types(self, component_type: str | ComponentType) -> list[ParameterType]:
        """The ParameterTypes declared for ``component_type``.

        ``component_type`` may be a type name (resolved via
        ``get_component_type``) or a ``ComponentType``, which is verified
        as belonging to this framework (normalised-name comparison).
        """
        if isinstance(component_type, str):
            component_type = self.get_component_type(component_type)
        elif not self.has_component_type(component_type):
            raise ValueError(f"Invalid component type for {self.name} framework")
        return list(component_type.parameter_types)


class ComponentModelFramework(Framework):
    def __init__(self, name: str = "ComponentModelFramework") -> None:
        self._name = name

    @property
    def name(self) -> str:
        return self._name

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        name = data.get("name")
        if not isinstance(name, str):
            raise ValueError("`name` must be a string")

        component_type = data.get("component_type")
        if isinstance(component_type, ComponentType):
            component_type = component_type.name
            data = {**data, "component_type": component_type}
        if not isinstance(component_type, str):
            raise ValueError("`component_type` must be a string or ComponentType")

        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented for ComponentModelFramework")


class _EveryAttribute(frozenset[str]):
    # Only `in` answers "every attribute": iterating it, or taking its length, sees an
    # empty set, so a caller must test membership and never enumerate it.
    def __contains__(self, item: object) -> bool:
        return True


class UnsupportedFramework(ComponentModelFramework):
    """A framework Composer does not support. It declares no series capability, so any
    attribute may hold a series."""

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        # The component class refuses a series on an attribute it does not list, and a
        # generic one lists none, so a series is attached after the build.
        series = {k: v for k, v in data.items() if k not in NOT_ATTRIBUTES and is_series_value(v)}
        component = super().build_component({k: v for k, v in data.items() if k not in series})
        for attribute, values in series.items():
            component.set_parameter(
                Parameter(attribute=attribute, values=values),
                capable=_EVERY_ATTRIBUTE,
            )
        return component


_EVERY_ATTRIBUTE = _EveryAttribute()


def get_framework_or_fallback(framework_name: str) -> Framework:
    _discover_if_set()
    normalised_name = NamedModel.normalise_name(framework_name, "framework name")
    if normalised_name in _frameworks:
        return _frameworks[normalised_name]
    else:
        return ComponentModelFramework()


def get_series_fields(component: ComponentModel, framework_name: str) -> frozenset[str]:
    """The attributes of ``component`` that may carry a per-timestep series.

    Resolution order: the registered framework's ``ComponentType`` for this
    component type first (so a generic-fallback ``ComponentModel`` of a known
    type still gets the right capability), then the component's own class
    ``series_fields`` (for frameworks without runtime component metadata). An
    unknown type with a bare instance yields the empty set, so any series set
    against it is rejected downstream.

    The component's *class* is consulted, not the instance, so a stray extra
    field named ``series_fields`` cannot shadow the capability declaration.
    """
    framework = get_framework_or_fallback(framework_name)
    if isinstance(framework, UnsupportedFramework):
        return _EVERY_ATTRIBUTE
    target = NamedModel.normalise_name(component.component_type, "component type")
    for component_type in framework.component_types:
        if NamedModel.normalise_name(component_type.name, "component type") == target:
            return component_type.series_fields
    return type(component).series_fields


def _find_parameter_type(
    component_type: str, attribute: str, framework_name: str
) -> ParameterType | None:
    """The framework's ``ParameterType`` for an attribute of a component type.

    The component type is matched normalised, so a stored type differing in case still
    resolves. The attribute is matched exactly, as ``ComponentType.find_parameter_type``
    matches it, so a family member answers as its base.
    """
    framework = get_framework_or_fallback(framework_name)
    target = NamedModel.normalise_name(component_type, "component type")
    for candidate in framework.component_types:
        if NamedModel.normalise_name(candidate.name, "component type") == target:
            return candidate.find_parameter_type(attribute)
    return None


_DECLARED_KIND: dict[SeriesSupport, ValueKind | None] = {
    SeriesSupport.NONE: ValueKind.CONSTANT,
    SeriesSupport.OPTIONAL: None,
    SeriesSupport.REQUIRED: ValueKind.SERIES,
}


def find_declared_kind(
    component_type: str, attribute: str, framework_name: str
) -> ValueKind | None:
    """The kind a framework says an attribute has, or None if it says nothing.

    ``None`` is the answer in two cases, and both mean the framework has no
    opinion to contradict: an attribute it does not declare at all, and one it
    declares as ``SeriesSupport.OPTIONAL``.

    Separate from ``get_series_fields``, where "not capable" and "not
    declared" are the same empty answer.
    """
    found = _find_parameter_type(component_type, attribute, framework_name)
    return None if found is None else _DECLARED_KIND[found.series_support]


def is_writable_outside_a_solve(component_type: str, attribute: str, framework_name: str) -> bool:
    """Whether a caller outside a solve may write one, which is why an attribute the
    framework declares as a solver output answers False.

    A member of a declared family answers as its base, so ``p2`` is refused as ``p1`` is.
    An attribute neither declared nor in a family answers True, which also covers a
    framework this deployment does not register, since it declares nothing at all.
    """
    found = _find_parameter_type(component_type, attribute, framework_name)
    if found is None:
        return True
    return found.series_support is not SeriesSupport.NONE and not found.is_output_field
