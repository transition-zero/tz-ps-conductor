"""Framework-agnostic remote solver (a ``tz_ps_runner`` plugin), registered as the default.

Depends only on the runner port — no framework runtime — so a cloud/event
deployment installs this and nothing else on the solve side.
"""

from tz_ps_runner import register_default_solver

from tz_ps_solver_remote.inbound import handle_completion, handle_started
from tz_ps_solver_remote.remote import Dispatch, RemoteSolver


def register() -> None:
    """The entry-point discovery hook; registers the remote solver as the default."""
    register_default_solver(RemoteSolver())


__all__ = [
    "RemoteSolver",
    "Dispatch",
    "handle_started",
    "handle_completion",
    "register",
]
