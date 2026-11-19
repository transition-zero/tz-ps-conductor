from __future__ import annotations

import importlib.metadata
import logging
import os
from contextlib import suppress
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Any, ClassVar

from pydantic import ConfigDict, model_validator
from tz_ps_datawarehouse import StorageConfig
from tz_ps_models import Config

from tz_ps_conductor.dependencies import get_config
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

logger = logging.getLogger(__name__)

SEED_ENV_VAR = "TZ_PS_CONDUCTOR_SEED"
DEMO_DATA_ENTRY_POINT_GROUP = "tz_ps_conductor.demo_data"
MARKER_FILENAME = "demo-data-seeded"


class SeedConfig(Config):
    key: ClassVar[str] = "seed"

    model_config = ConfigDict(extra="forbid", frozen=True)

    demo_data: bool = True
    """False means no start writes the demo project. `TZ_PS_CONDUCTOR_SEED`, when set,
    replaces it, so a launcher can switch the seed without editing the document."""

    @model_validator(mode="before")
    @classmethod
    def _build_with_the_environment_variable(cls, data: Any) -> Any:
        raw = os.environ.get(SEED_ENV_VAR, "").strip()
        if not raw or not isinstance(data, dict):
            return data
        return {**data, "demo_data": raw}


class SeedResult(StrEnum):
    """What a write of the demo project did. `FOUND_NO_DEMO_DATA` is normal at a start-up,
    where no package need announce demo data, and an error for `tz-ps-conductor seed`,
    which a person asked for."""

    WROTE_THE_DEMO_PROJECT = "wrote-the-demo-project"
    FOUND_THE_DEMO_PROJECT = "found-the-demo-project"
    FOUND_NO_DEMO_DATA = "found-no-demo-data"


@dataclass(frozen=True)
class DemoProject:
    """What a package announcing `tz_ps_conductor.demo_data` answers. Its networks must
    need no solver, so that a seed takes no measurable time."""

    name: str
    description: str
    networks: tuple[Network, ...]


def write_demo_project() -> SeedResult:
    """The rule of `tz-ps-conductor seed`: it writes whenever the demo project is absent,
    even on a root that holds projects of the person's own. It writes nothing when the
    project is there already, even one that has lost its networks."""
    demo = _find_demo_project()
    if demo is None:
        return SeedResult.FOUND_NO_DEMO_DATA
    if _has_project(demo.name):
        return SeedResult.FOUND_THE_DEMO_PROJECT
    _create_demo_project(demo)
    return SeedResult.WROTE_THE_DEMO_PROJECT


def write_demo_project_at_first_start() -> bool:
    """The rule of the server's start-up: it writes only into a root that holds no projects
    at all and no marker, so a person who deletes every project keeps an empty app. A root
    that holds the demo project alone and no marker is a first seed that a kill cut short,
    and gets the networks it lacks."""
    if not get_config(SeedConfig).demo_data or _build_marker_path().exists():
        return False
    demo = _find_demo_project()
    if demo is None:
        return False
    held = [project.name for project in Project.list_projects()]
    if not held:
        _create_demo_project(demo)
        return True
    if held == [demo.name]:
        return _write_the_missing_demo_networks(demo)
    return False


def _create_demo_project(demo: DemoProject) -> None:
    """Deletes a project it created but could not fill, so a retry writes every network
    rather than adding to a part-written project. The marker is written last, so a root
    that refused the networks is offered them again at the next start, and a marker that
    cannot be written keeps the project the networks went into."""
    project = Project.create(demo.name, demo.description)
    try:
        for network in demo.networks:
            project.save_network(network, title=f"Seed the {network.name} network")
    except Exception:
        with suppress(Exception):
            project.delete(cascade=True)
        raise
    _write_marker()


def _write_the_missing_demo_networks(demo: DemoProject) -> bool:
    """A killed process leaves a part-written project that no `except` saw, so the next
    start finishes it. Without this the project keeps one network for good: it is a project,
    so no later start writes into the root."""
    project = Project.get(demo.name)
    held = {record.key.name for record in project.list_network_records()}
    missing = [network for network in demo.networks if network.name not in held]
    for network in missing:
        project.save_network(network, title=f"Seed the {network.name} network")
    _write_marker()
    return bool(missing)


def _has_project(name: str) -> bool:
    return any(project.name == name for project in Project.list_projects())


def _find_demo_project() -> DemoProject | None:
    """The demo networks name a framework, which this package may not import, so the
    deployment layer announces them by entry point. None when no package announces one, or
    when the one that does fails to build its networks."""
    found = sorted(
        importlib.metadata.entry_points(group=DEMO_DATA_ENTRY_POINT_GROUP),
        key=lambda entry_point: entry_point.name,
    )
    if not found:
        logger.warning(
            "no package announces demo data under %r, so none is written",
            DEMO_DATA_ENTRY_POINT_GROUP,
        )
        return None
    if len(found) > 1:
        logger.warning(
            "%d packages announce demo data under %r; using %r",
            len(found),
            DEMO_DATA_ENTRY_POINT_GROUP,
            found[0].value,
        )
    return _build_demo_project(found[0])


def _build_demo_project(entry_point: importlib.metadata.EntryPoint) -> DemoProject | None:
    try:
        built = entry_point.load()()
    except Exception:
        logger.exception("skipping the demo data %r", entry_point.value)
        return None
    if not isinstance(built, DemoProject):
        logger.error("skipping the demo data %r: it answers no DemoProject", entry_point.value)
        return None
    return built


def _build_marker_path() -> Path:
    return get_config(StorageConfig).state_path / MARKER_FILENAME


def _write_marker() -> None:
    """A root that takes the networks but refuses the marker keeps the project; it is
    offered the demo project again only once every project on it is deleted."""
    path = _build_marker_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    except OSError:
        logger.warning("the demo project is written but %s is not", path, exc_info=True)
