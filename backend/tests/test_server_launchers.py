from __future__ import annotations

from typing import Any

import yaml
from tz_ps_testing.paths import REPOSITORY

from tz_ps_conductor.seed import SEED_ENV_VAR

_WORKFLOWS = REPOSITORY / ".github" / "workflows"
_LAUNCHERS = ("tz-ps-conductor serve", "tz-ps-http")


def _read_steps(workflow: dict[str, Any]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    return [
        (job, step)
        for job in workflow.get("jobs", {}).values()
        for step in job.get("steps", [])
        if isinstance(step, dict)
    ]


def _holds_the_seed_off(*scopes: dict[str, Any]) -> bool:
    return any(str(scope.get("env", {}).get(SEED_ENV_VAR, "")) == "0" for scope in scopes)


def test_every_workflow_that_starts_a_server_switches_the_demo_seed_off() -> None:
    """A workflow's server writes the demo project into its empty root, which changes what
    a crawl finds and what a suite sees. `make serve` is the opposite case: a person wants
    the project, so backend/scripts/serve.sh sets nothing."""
    unguarded = []
    for path in sorted(_WORKFLOWS.glob("*.yml")):
        workflow = yaml.safe_load(path.read_text(encoding="utf-8"))
        for job, step in _read_steps(workflow):
            command = str(step.get("run", ""))
            if not any(launcher in command for launcher in _LAUNCHERS):
                continue
            if not _holds_the_seed_off(workflow, job, step):
                unguarded.append(f"{path.name}: {step.get('name', command.splitlines()[0])}")

    assert unguarded == [], (
        f"{', '.join(unguarded)} start a server without {SEED_ENV_VAR}=0, so each writes "
        f"the demo project into its storage root."
    )
