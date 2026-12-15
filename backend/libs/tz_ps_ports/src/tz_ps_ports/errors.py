from __future__ import annotations

from collections.abc import Sequence
from enum import StrEnum

from tz_ps_models import FailureReason, LocatedMessage, ObjectKey
from tz_ps_models.errors import build_located_listing


class LoadFailureReason(StrEnum):
    """Why a network file could not be read - a closed vocabulary a caller branches on.

    Every one is decidable from what the filesystem or the reader reports, which
    is what earns a member its place. ``NOT_A_FILE`` covers a path that is not a
    local file at all, a directory included.

    No member names a framework or a file format. This vocabulary belongs to the
    ``NetworkFileReader`` contract, which every format's reader raises against, so a member
    naming either would leave a second reader reporting its failure in the wrong terms,
    or growing the vocabulary one member per format. ``LOAD_FAILED`` is the catch-all,
    and which reader failed, in what format, is in the detail.

    ``UNREADABLE_CONTENT`` covers both a file that is not the expected format at all
    and one that is, but holds a value the reader will not decode. No reader reliably
    separates the two, which is why they share a member.
    """

    FILE_NOT_FOUND = "file_not_found"
    PERMISSION_DENIED = "permission_denied"
    NOT_A_FILE = "not_a_file"
    UNREADABLE_CONTENT = "unreadable_content"
    LOAD_FAILED = "load_failed"


class NetworkLoadError(Exception):
    """A network file could not be read into a framework's own network object.

    Distinct from a translate failure, which happens after a successful read and
    raises what it raises today. The originating exception is chained as the
    cause, except under ``NOT_A_FILE``: that path is refused before anything is
    opened, so nothing has raised.

    ``detail`` is a hint and never something to branch on - PyPSA does not
    reliably distinguish a file that is not a network from one whose schema it
    cannot read.

    Both arguments are passed to ``Exception.__init__``, so ``args`` matches the
    constructor. Python rebuilds an exception by calling its class with ``args``, and
    passing only the formatted message rebuilds it with a string where the reason
    belongs - which raises rather than returning the error, anywhere it crosses a
    process. ``__str__`` is what keeps the message readable.
    """

    def __init__(self, reason: LoadFailureReason, detail: str | None = None) -> None:
        super().__init__(reason, detail)
        self.reason = reason
        self.detail = detail

    def __str__(self) -> str:
        return self.detail or self.reason.value


class UnwritableNetworkError(Exception):
    """A format's writer refused the network it was given.

    ``problems`` names each place the writer refused, and a writer that locates none
    raises it with ``detail`` alone, which is then every word the export has.

    A writer raises this and never ``SolveError``, which would carry an export's words
    into a solve of the code they share.
    """

    def __init__(self, problems: Sequence[LocatedMessage] = (), detail: str = "") -> None:
        self.problems = tuple(problems)
        self.detail = detail
        super().__init__(detail or self._build_listing())

    @property
    def summary(self) -> str:
        count = len(self.problems)
        return f"this format cannot write {count} part{'' if count == 1 else 's'} of this network"

    def _build_listing(self) -> str:
        return f"{self.summary}: {build_located_listing(self.problems)}"

    # Exception rebuilds itself from ``args``, which holds the message, not the list the
    # constructor takes.
    def __reduce__(
        self,
    ) -> tuple[type[UnwritableNetworkError], tuple[tuple[LocatedMessage, ...], str]]:
        return (type(self), (self.problems, self.detail))


class SolveError(Exception):
    """A domain solve failure (infeasible, timed-out, …) a Solver raises.

    Carries a ``FailureReason`` the runner maps straight onto the outcome.
    ``UNKNOWN`` carries no meaning of its own, so it requires a custom detail.

    Both arguments reach ``Exception.__init__`` so that ``args`` matches the
    constructor, for the reason ``TransientSolveError`` gives below. The runner turns
    this into an outcome rather than re-raising it, so it does not cross a process
    today; holding the shape means a later change that does re-raise it is not the
    thing that finds out.
    """

    def __init__(self, reason: FailureReason, detail: str | None = None) -> None:
        if reason is FailureReason.UNKNOWN and not detail:
            raise ValueError("FailureReason.UNKNOWN requires a custom detail message")
        super().__init__(reason, detail)
        self.reason = reason
        self.detail = detail

    def __str__(self) -> str:
        return self.detail or self.reason.value


class TransientSolveError(Exception):
    """An environmental solve failure a Solver raises when a retry may succeed.

    Keep the single ``detail`` argument: a durable adapter rebuilds a failed step's
    exception from ``args`` on replay, and a constructor that stops matching would lose
    the retry count.
    """

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


class SolveCancelledError(Exception):
    """A solver raises it when it stopped because ``SolveRequest.cancellation`` answered
    True. The run already holds its cancelled outcome."""


class SolveStoppedError(BaseException):
    """Raised in a solve that the stop of its process ended, or refused to start.

    It is not an ``Exception``, for the reason ``WorkflowRunStoppedError`` is not: an
    outcome recorded for the job, or an end DBOS recorded for its workflow, would stop
    another process continuing the solve.
    """


class ObjectNotFoundError(Exception):
    """No object sits at the key an ``ObjectStore`` was asked to read.

    The key reaches ``Exception.__init__`` so that ``args`` matches the constructor, for
    the reason ``TransientSolveError`` gives above: a rebuild from ``args`` that passed
    the formatted message would put a string where the key belongs.
    """

    def __init__(self, key: ObjectKey) -> None:
        super().__init__(key)
        self.key = key

    def __str__(self) -> str:
        return f"no object at {str(self.key)!r}"


class DuplicateHandoverKeyError(Exception):
    """One key was given for two objects of a handover, so they address one object.

    The key reaches ``Exception.__init__`` so that ``args`` matches the constructor, for
    the reason ``TransientSolveError`` gives above.
    """

    def __init__(self, key: ObjectKey) -> None:
        super().__init__(key)
        self.key = key

    def __str__(self) -> str:
        return f"a handover's objects cannot share the key {str(self.key)!r}"


class UnknownScheduledJobError(Exception):
    """The name reaches ``Exception.__init__`` so that ``args`` matches the constructor, as
    ``ObjectNotFoundError`` does."""

    def __init__(self, name: str) -> None:
        super().__init__(name)
        self.name = name

    def __str__(self) -> str:
        return f"no scheduled job is named {self.name!r}"


class StepNotRecordedError(Exception):
    """A ``StepRecorder`` raises it when it cannot record a step, so the step runs again when
    the run continues.

    The step key reaches ``Exception.__init__`` so that ``args`` matches the constructor, for
    the reason ``TransientSolveError`` gives above.
    """

    def __init__(self, step_key: str) -> None:
        super().__init__(step_key)
        self.step_key = step_key

    def __str__(self) -> str:
        return f"the recorder did not record the step {self.step_key!r}"


class WorkflowRunStoppedError(BaseException):
    """``WorkflowRuns.stop_runs`` raises it inside the run it stops, and ``run`` passes it
    on.

    It is not an ``Exception`` on purpose: a caller's ``except Exception``, DBOS's
    included, must not catch it, because anything that records an outcome for the run or
    its step would stop another process continuing it.
    """

    def __init__(self, run_id: str) -> None:
        super().__init__(run_id)
        self.run_id = run_id

    def __str__(self) -> str:
        return f"this process stopped the workflow run {self.run_id!r}"
