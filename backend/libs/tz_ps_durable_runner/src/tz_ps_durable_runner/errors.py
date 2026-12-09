from __future__ import annotations


class DurableRuntimeNotLaunchedError(RuntimeError):
    def __init__(self) -> None:
        super().__init__("the durable runtime was not launched; call start_durable_runtime() first")


class ImportStepsNotBoundError(RuntimeError):
    def __init__(self) -> None:
        super().__init__("the durable runtime was started with no import steps to run")


class ExportStepsNotBoundError(RuntimeError):
    def __init__(self) -> None:
        super().__init__("the durable runtime was started with no export steps to run")


_NO_MEASURES_BACKFILL = "the durable runtime was started with no measures backfill to run"
_NO_FIGURES_JOB = "the durable runtime was started with no figures job to run"

_NO_WORKFLOW_ENGINE = (
    "the durable runtime was started with no workflow engine; install tz-ps-workflow, "
    "which announces it in the tz_ps_conductor.workflow_runs entry point group"
)


class WorkflowRunsNotBoundError(RuntimeError):
    def __init__(self, message: str = _NO_WORKFLOW_ENGINE) -> None:
        """DBOS records the error and rebuilds it from its message."""
        super().__init__(message)


class MeasuresStepsNotBoundError(RuntimeError):
    def __init__(self, message: str = _NO_MEASURES_BACKFILL) -> None:
        """DBOS records the error and rebuilds it from its message."""
        super().__init__(message)


class FiguresStepsNotBoundError(RuntimeError):
    def __init__(self, message: str = _NO_FIGURES_JOB) -> None:
        """DBOS records the error and rebuilds it from its message."""
        super().__init__(message)


class SystemDatabaseMismatchError(RuntimeError):
    def __init__(self, launched_url: str, requested_url: str) -> None:
        super().__init__(
            f"the durable runtime is already launched against {launched_url!r} and "
            f"cannot be relaunched against {requested_url!r}; call stop_durable_runtime() first"
        )


class PublishFailedError(RuntimeError):
    """Do not catch this inside the workflow: the escape is what marks the workflow ERROR,
    which is the list a re-publish reads."""

    def __init__(self, job_id: str, detail: str) -> None:
        super().__init__(f"could not publish the results of job {job_id!r}: {detail}")
