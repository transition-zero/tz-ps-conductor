from __future__ import annotations

import importlib
import importlib.metadata
import logging
import threading
import types
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Final

from tz_ps_workflow._step_definition import Recovery, find_step_definition, is_step_defined_in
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
    package: str
    module: str
    function_name: str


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

    def validate_usable_step(self, function: Callable[..., object]) -> None:
        module = function.__module__
        broken = next((failed for failed in self.broken if failed.module == module), None)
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

    def _list_named(self, name: str) -> list[StepDescription]:
        return [step for step in self.steps if step.name == name]


_lock = threading.Lock()
_discovered: StepRegistry | None = None


def discover_steps() -> StepRegistry:
    """Reads the entry points and imports the modules they announce, once per process."""
    global _discovered
    with _lock:
        if _discovered is None:
            _discovered = _build_registry()
        return _discovered


def list_steps() -> list[StepDescription]:
    return discover_steps().list_usable_steps()


def _build_registry() -> StepRegistry:
    steps: list[StepDescription] = []
    broken: list[_BrokenModule] = []
    for entry_point in _list_entry_points_once_per_module():
        package = entry_point.dist.name if entry_point.dist is not None else entry_point.name
        try:
            module = importlib.import_module(entry_point.value)
        except Exception as error:
            logger.exception("skipping the step module %r of %r", entry_point.value, package)
            broken.append(_BrokenModule(package, entry_point.value, _build_cause(error)))
            continue
        steps.extend(_iterate_steps_of(module, package))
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
    for function_name, value in vars(module).items():
        definition = find_step_definition(value)
        # An alias, such as add_one_v0 = add_one, is the same step under a second name.
        is_own_name = function_name == getattr(value, "__name__", None)
        if definition is not None and is_own_name and is_step_defined_in(value, module.__name__):
            yield StepDescription(
                name=definition.name,
                version=definition.version,
                recovery=definition.recovery,
                label=definition.label,
                group=definition.group,
                package=package,
                module=module.__name__,
                function_name=function_name,
            )


def _build_cause(error: Exception) -> str:
    return f"{type(error).__name__}: {error}"
