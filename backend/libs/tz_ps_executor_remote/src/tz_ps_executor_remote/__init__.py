"""Framework-agnostic remote executor: delegate solves to an external service.

Carries no framework runtime, so a cloud/event deployment installs this and nothing
else on the solve side. Selected by assigning the executor —
``runner.executor = RemoteExecutor(dispatch=...)``, or ``Runner(executor=...)``;
completions arrive back through the inbound handlers.
"""

from tz_ps_executor_remote.inbound import handle_completion, handle_started
from tz_ps_executor_remote.remote import Dispatch, RemoteExecutor

__all__ = [
    "RemoteExecutor",
    "Dispatch",
    "handle_started",
    "handle_completion",
]
