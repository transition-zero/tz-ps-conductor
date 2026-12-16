"""The names that an edit has given the definitions of a workflow, and those it has removed."""

from __future__ import annotations

from collections.abc import Collection, Mapping
from dataclasses import dataclass, field, replace

from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._reference_names import Names

_Renames = dict[str, str | None]
"""The name a definition had before the edit, to the one it has now, or None once removed."""

_Owned = set[tuple[str | None, str]]
"""Variables, and parameters beside the name that their function has now."""


@dataclass
class NameHistory:
    _variables: _Renames
    _functions: _Renames
    _parameters: dict[str, _Renames]
    """By the name its function had before the edit."""

    _removed: _Owned = field(default_factory=set)

    @classmethod
    def build(cls, graph: WorkflowGraph) -> NameHistory:
        return cls(
            {variable.name: variable.name for variable in graph.variables},
            {function.name: function.name for function in graph.functions},
            {
                function.name: {held.name: held.name for held in function.parameters}
                for function in graph.functions
            },
        )

    def record(self, names: Names, graph: WorkflowGraph) -> None:
        """``graph`` is the one that ``names`` led to."""
        for original, now in self._functions.items():
            if now is not None:
                held = self._parameters[original]
                self._parameters[original] = _build_next(held, names.parameters.get(now, {}))
        self._variables = _build_next(self._variables, names.variables)
        self._functions = _build_next(self._functions, names.functions)
        gone: _Owned = {(None, name) for name, now in names.variables.items() if now is None}
        for function_name, parameters in names.parameters.items():
            gone |= {(function_name, name) for name, now in parameters.items() if now is None}
        renamed: _Owned = {
            (None if owner is None else names.functions.get(owner) or owner, name)
            for owner, name in self._removed | gone
        }
        self._removed = renamed - _list_defined(graph)

    def is_removed(self, name: str, function_name: str | None) -> bool:
        """Of a variable, or of a parameter of the function that now has the name."""
        return (function_name, name) in self._removed

    def find_parameter(self, function_name: str, name: str) -> str | None:
        """The name that a parameter has now, or None once removed. Both names are those from
        before the edit."""
        return self._parameters[function_name][name]

    def build_names(self, steps: Mapping[str, str], graph: WorkflowGraph) -> Names:
        """From the names before the edit to those of ``graph``. What is gone keeps the name it
        had, marked where another thing has that name now, so a read of the one never passes
        for a read of the other."""
        defined = _list_defined(graph)
        functions = {function.name for function in graph.functions}
        return Names(
            steps,
            _build_shown(self._variables, {name for owner, name in defined if owner is None}),
            _build_shown(self._functions, functions),
            {
                original: _build_shown(
                    renames,
                    {name for owner, name in defined if owner == self._functions[original]}
                    # A function that is gone has no name for another parameter to take.
                    if self._functions[original] is not None
                    else set(),
                )
                for original, renames in self._parameters.items()
            },
        )


def build_names_with_removed_marked(names: Names) -> Names:
    """A read of what is gone takes a name that no later definition can have."""
    return replace(
        names,
        variables=_build_marked(names.variables),
        parameters={
            function_name: _build_marked(parameters)
            for function_name, parameters in names.parameters.items()
        },
    )


def _build_marked(renames: Mapping[str, str | None]) -> dict[str, str]:
    return {name: now or _build_removed_name(name) for name, now in renames.items()}


def _build_removed_name(name: str) -> str:
    return f"{name} (removed)"


def _build_shown(renames: _Renames, taken: Collection[str]) -> dict[str, str]:
    return {
        original: now or (_build_removed_name(original) if original in taken else original)
        for original, now in renames.items()
    }


def _list_defined(graph: WorkflowGraph) -> _Owned:
    defined: _Owned = {(None, variable.name) for variable in graph.variables}
    for function in graph.functions:
        defined |= {(function.name, parameter.name) for parameter in function.parameters}
    return defined


def _build_next(held: _Renames, names: Mapping[str, str | None]) -> _Renames:
    return {
        original: None if now is None else names.get(now, now) for original, now in held.items()
    }
