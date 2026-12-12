from __future__ import annotations

import importlib
import importlib.metadata
import inspect
import logging
import threading
import types
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from functools import cached_property
from typing import Final

from tz_ps_models import RequiredStep

from tz_ps_workflow._step_definition import Recovery, find_step_definition, is_step_defined_in
from tz_ps_workflow._step_types import (
    StepParameter,
    StepSignature,
    StepValueType,
    build_step_signature,
)
from tz_ps_workflow.errors import DuplicateStepNameError, StepPackageBrokenError, UnknownStepError

STEP_ENTRY_POINT_GROUP: Final = "tz_ps_workflow.steps"

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class StepDescription:
    """``package`` is the distribution whose entry point announced ``module``."""

    name: str
    version: int
    recovery: Recovery
    label: str | None
    group: str | None
    description: str | None
    package: str
    module: str
    function_name: str
    function: Callable[..., object] = field(compare=False, repr=False)

    # Read on first ask, not at build: a solve child reads the registry under a hard memory
    # limit and never asks.
    @cached_property
    def signature(self) -> StepSignature:
        return build_step_signature(self.function)

    @property
    def parameters(self) -> tuple[StepParameter, ...]:
        return self.signature.parameters

    @property
    def output(self) -> StepValueType:
        return self.signature.output

    @property
    def is_editable(self) -> bool:
        return self.signature.is_editable


@dataclass(frozen=True)
class _Announcement:
    package: str
    module: str


@dataclass(frozen=True)
class _BrokenModule:
    package: str
    module: str
    cause: str


@dataclass(frozen=True)
class StepRegistry:
    """Every step a ``tz_ps_workflow.steps`` entry point announces, and each announced module
    that failed to import."""

    steps: tuple[StepDescription, ...]
    broken: tuple[_BrokenModule, ...]

    def list_usable_steps(self) -> list[StepDescription]:
        """Two packages that announce one step name make both unusable."""
        usable = [step for step in self.steps if len(self._list_named(step.name)) == 1]
        return sorted(usable, key=lambda step: step.name)

    def has_step(self, module: str, function_name: str) -> bool:
        return any(
            step.module == module and step.function_name == function_name for step in self.steps
        )

    def build_required_step(self, function: Callable[..., object]) -> RequiredStep:
        """For a step that ``validate_usable_step`` accepts."""
        module, function_name = function.__module__, function.__name__
        found = next(
            step
            for step in self.steps
            if step.module == module and step.function_name == function_name
        )
        return RequiredStep(
            name=found.name, version=found.version, module=module, package=found.package
        )

    def can_run(self, required: RequiredStep) -> bool:
        """A newer version of the step can run it, an older one cannot."""
        return self._find_broken(required.module) is None and any(
            step.module == required.module
            and step.name == required.name
            and step.version >= required.version
            for step in self.steps
        )

    def validate_imported_module(self, module: str) -> None:
        broken = self._find_broken(module)
        if broken is not None:
            raise StepPackageBrokenError(
                f"the step module {module!r} of the package {broken.package!r} failed to import "
                f"when the steps were discovered: {broken.cause}"
            )

    def validate_usable_step(self, function: Callable[..., object]) -> None:
        module = function.__module__
        broken = self._find_broken(module)
        if broken is not None:
            raise StepPackageBrokenError(
                f"the step {function.__name__!r} comes from the module {module!r} of the "
                f"package {broken.package!r}, which failed to import when the steps were "
                f"discovered: {broken.cause}"
            )
        if not any(step.module == module for step in self.steps):
            raise UnknownStepError(
                f"the step {function.__name__!r} comes from the module {module!r}, which no "
                f"{STEP_ENTRY_POINT_GROUP} entry point announces; a run uses only the steps "
                "of an installed package that announces them"
            )
        if not self.has_step(module, function.__name__):
            raise UnknownStepError(
                f"the step {function.__name__!r} of the module {module!r} is not one that the "
                "package registers, so a run cannot use it"
            )
        self._validate_one_package_names(function)

    def _validate_one_package_names(self, function: Callable[..., object]) -> None:
        definition = find_step_definition(function)
        named = self._list_named(definition.name) if definition is not None else []
        if len(named) > 1:
            announced = sorted((step.package, step.module) for step in named)
            packages = ", ".join(f"{package!r} ({module})" for package, module in announced)
            raise DuplicateStepNameError(
                f"the step name {named[0].name!r} is announced by {packages}, so neither "
                "step can be used"
            )

    def _find_broken(self, module: str) -> _BrokenModule | None:
        return next((failed for failed in self.broken if failed.module == module), None)

    def _list_named(self, name: str) -> list[StepDescription]:
        return [step for step in self.steps if step.name == name]


_lock = threading.Lock()
_announced: tuple[_Announcement, ...] | None = None
_discovered: StepRegistry | None = None


def discover_step_modules() -> frozenset[str]:
    """Reads the entry points once per process and imports nothing. ``discover_steps`` imports
    these modules and no other, so the parser and a run refuse the same modules."""
    with _lock:
        return frozenset(announcement.module for announcement in _read_announcements())


def discover_steps() -> StepRegistry:
    """Imports the modules that the entry points announce, once per process."""
    global _discovered
    with _lock:
        if _discovered is None:
            _discovered = _build_registry(_read_announcements())
        return _discovered


def list_steps() -> list[StepDescription]:
    return discover_steps().list_usable_steps()


def _read_announcements() -> tuple[_Announcement, ...]:
    """The caller holds ``_lock``."""
    global _announced
    if _announced is None:
        _announced = tuple(map(_build_announcement, _list_entry_points_once_per_module()))
    return _announced


def _build_announcement(entry_point: importlib.metadata.EntryPoint) -> _Announcement:
    package = entry_point.dist.name if entry_point.dist is not None else entry_point.name
    return _Announcement(package, entry_point.value)


def _build_registry(announcements: tuple[_Announcement, ...]) -> StepRegistry:
    steps: list[StepDescription] = []
    broken: list[_BrokenModule] = []
    for announcement in announcements:
        package = announcement.package
        try:
            module = importlib.import_module(announcement.module)
            module_steps = list(_iterate_steps_of(module, package))
        except Exception as error:
            logger.exception("skipping the step module %r of %r", announcement.module, package)
            broken.append(_BrokenModule(package, announcement.module, _build_cause(error)))
            continue
        steps.extend(module_steps)
    return StepRegistry(tuple(steps), tuple(broken))


def _list_entry_points_once_per_module() -> list[importlib.metadata.EntryPoint]:
    """A module that two entry points announce is read once, or each of its step names would
    count as announced twice, and no step of it could be used."""
    seen: set[str] = set()
    unique: list[importlib.metadata.EntryPoint] = []
    for entry_point in importlib.metadata.entry_points(group=STEP_ENTRY_POINT_GROUP):
        if entry_point.value not in seen:
            seen.add(entry_point.value)
            unique.append(entry_point)
    return unique


def _iterate_steps_of(module: types.ModuleType, package: str) -> Iterator[StepDescription]:
    for function_name, value in list(vars(module).items()):
        try:
            description = _find_step_description(module, package, function_name, value)
        except Exception:
            logger.warning(
                "skipping the member %r of the module %r of %r, which cannot be read",
                function_name,
                module.__name__,
                package,
                exc_info=True,
            )
            continue
        if description is not None:
            yield description


def _find_step_description(
    module: types.ModuleType, package: str, function_name: str, value: object
) -> StepDescription | None:
    if not inspect.isfunction(value):
        return None
    definition = find_step_definition(value)
    # An alias, such as add_one_v0 = add_one, is the same step under a second name.
    is_own_name = function_name == value.__name__
    if definition is None or not is_own_name or not is_step_defined_in(value, module.__name__):
        return None
    if type(definition.name) is not str or type(definition.version) is not int:
        logger.warning(
            "skipping the step %r of %r, whose name %r is not a str or whose version %r "
            "is not an int",
            function_name,
            package,
            definition.name,
            definition.version,
        )
        return None
    return StepDescription(
        name=definition.name,
        version=definition.version,
        recovery=definition.recovery,
        label=definition.label,
        group=definition.group,
        description=definition.description,
        package=package,
        module=module.__name__,
        function_name=function_name,
        function=value,
    )


def _build_cause(error: Exception) -> str:
    try:
        return f"{type(error).__name__}: {error}"
    except Exception:
        return type(error).__name__
