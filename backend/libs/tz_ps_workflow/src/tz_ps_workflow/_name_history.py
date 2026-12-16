"""The names that an edit has given the definitions of a workflow, and those it has removed."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field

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
        defined: _Owned = {(None, variable.name) for variable in graph.variables}
        for function in graph.functions:
            defined |= {(function.name, parameter.name) for parameter in function.parameters}
        renamed: _Owned = {
            (None if owner is None else names.functions.get(owner) or owner, name)
            for owner, name in self._removed | gone
        }
        self._removed = renamed - defined

    def is_removed(self, name: str, function_name: str | None) -> bool:
        """Of a variable, or of a parameter of the function that now has the name."""
        return (function_name, name) in self._removed

    def build_names(self, steps: Mapping[str, str]) -> Names:
        """From the names before the edit to those of now. A function that is gone gets a name
        that none can have, because another function can have taken its own."""
        functions = {
            original: f"{original} (removed)" if now is None else now
            for original, now in self._functions.items()
        }
        return Names(steps, self._variables, functions, self._parameters)


def _build_next(held: _Renames, names: Mapping[str, str | None]) -> _Renames:
    return {
        original: None if now is None else names.get(now, now) for original, now in held.items()
    }
