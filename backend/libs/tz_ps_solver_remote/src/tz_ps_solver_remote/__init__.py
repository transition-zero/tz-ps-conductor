"""Framework-agnostic remote solver (a ``tz_ps_runner`` plugin).

Installing this package registers a *default* solver that fires solves at an
external service. It depends only on the runner port — no framework runtime — so
a cloud/event deployment installs this and nothing else on the solve side.
"""

from tz_ps_runner import register_default_solver

from tz_ps_solver_remote.inbound import handle_completion, handle_started
from tz_ps_solver_remote.remote import Dispatch, RemoteSolver


def register() -> None:
    """Register the remote solver as the default. The entry-point discovery hook.

    Registered without a dispatch here (dev/monorepo has no cloud wired); a real
    deployment configures the transport. Idempotent via ``register_default_solver``.
    """
    register_default_solver(RemoteSolver())


__all__ = [
    "RemoteSolver",
    "Dispatch",
    "handle_started",
    "handle_completion",
    "register",
]
