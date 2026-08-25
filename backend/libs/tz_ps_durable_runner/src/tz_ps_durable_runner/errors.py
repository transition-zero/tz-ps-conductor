from __future__ import annotations


class DurableRuntimeNotLaunchedError(RuntimeError):
    def __init__(self) -> None:
        super().__init__("the durable runtime was not launched; call launch() first")


class SystemDatabaseMismatchError(RuntimeError):
    def __init__(self, launched_url: str, requested_url: str) -> None:
        super().__init__(
            f"the durable runtime is already launched against {launched_url!r} and "
            f"cannot be relaunched against {requested_url!r}; call shutdown() first"
        )


class PublishFailedError(RuntimeError):
    """Raised by the workflow body once the storage retries are spent.

    It escapes on purpose: the outcome is recorded by the step before it, so DBOS marks
    the workflow ERROR and the run appears in the list of work another attempt can
    still publish.
    """

    def __init__(self, job_id: str, detail: str) -> None:
        super().__init__(f"could not publish the results of job {job_id!r}: {detail}")
        self.job_id = job_id
        self.detail = detail
