from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict

from tz_ps_models.run import NetworkRef
from tz_ps_models.types import StorableText


class SavedStepOutput(BaseModel):
    """One save of a step's output to the warehouse, by the ``save`` step or by
    ``WorkflowRun.save_step_output``. It names the workflow by the project, the name and the
    version that the run's own request holds, so the row outlives the run record."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    workflow_run_id: StorableText
    step_key: StorableText
    project: StorableText | None = None
    workflow_name: StorableText | None = None
    workflow_version_id: StorableText | None = None
    network: NetworkRef
    saved_at: datetime
