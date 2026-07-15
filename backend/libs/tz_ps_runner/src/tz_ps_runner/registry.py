"""The backend registry — resolve a SolverBackend by framework name.

dw_models stays a pure model layer, so the backend is not stored on Framework.
Instead the runner keeps this registry keyed by the *same* tidied framework name
Framework uses, so ``get_backend(network.framework)`` finds the backend an
adapter registered for that framework (e.g. tz_ps_pypsa registers under
``"pypsa"`` on import).

Registration mirrors ``Framework.register``: re-registering a name is a no-op
that returns the existing backend, so a double import does not clobber it.
"""

from __future__ import annotations

from tz_ps_dw_models.framework import _tidy_framework_name

from tz_ps_runner.backend import SolverBackend

_backends: dict[str, SolverBackend] = {}


class UnknownBackendError(KeyError):
    """Raised when no backend is registered for a framework."""

    def __init__(self, framework_name: str, available: list[str]) -> None:
        super().__init__(
            f"no solver backend registered for framework {framework_name!r}. "
            f"Registered: {sorted(available)}"
        )
        self.framework_name = framework_name
        self.available = available


def register_backend(framework_name: str, backend: SolverBackend) -> SolverBackend:
    """Register a backend for a framework, or return the existing one.

    Keyed by the tidied framework name so it aligns with the Framework registry.
    """
    key = _tidy_framework_name(framework_name)
    if key in _backends:
        return _backends[key]
    _backends[key] = backend
    return backend


def get_backend(framework_name: str) -> SolverBackend:
    """The backend registered for a framework, or raise UnknownBackendError."""
    key = _tidy_framework_name(framework_name)
    if key not in _backends:
        raise UnknownBackendError(framework_name, list(_backends))
    return _backends[key]
