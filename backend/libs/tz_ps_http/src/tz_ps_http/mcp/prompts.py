from __future__ import annotations

from pathlib import Path
from typing import NoReturn

from mcp.server import MCPServer
from mcp.shared.exceptions import MCPError
from mcp.types import INVALID_PARAMS
from tz_ps_models import Framework, UnknownFrameworkError, VersionId

from tz_ps_conductor import (
    NetworkNotFoundError,
    Project,
    ProjectNotFoundError,
    VersionNotFoundError,
)
from tz_ps_http.mcp.reference_resources import FRAMEWORKS_URI

BUILDING = "building"
SOLVING = "solving"
IMPORTING = "importing"


def add_prompts(server: MCPServer, import_folder: Path) -> None:
    """Each prompt names no framework itself: it adds the framework guide's notes for its
    workflow."""

    @server.prompt(
        title="Build a network from CSV files",
        description="Build a network in Conductor from CSV files in the import folder.",
    )
    def build_network_from_csvs(files: str, framework: str, project: str | None = None) -> str:
        declared = _get_framework(framework)
        target = f"in the project {project!r}" if project else "in a new project"
        return _add_notes(
            f"Build a {declared.name} network {target} from these files in {import_folder}: "
            f"{files}\n\n"
            f"1. Read {FRAMEWORKS_URI}/{declared.name}/component-types, then "
            f"{FRAMEWORKS_URI}/{declared.name}/component-types/<type> for each type you will "
            "add. Map each CSV column to a declared field, and check its unit and default there. "
            "Ask me about a column that maps to no field, or whose unit differs, before you "
            "write.\n"
            "2. Read the files and tell me which components and series you will build from them. "
            "Wait for me to agree.\n"
            "3. create_project if it does not exist, then create_network. Give it its timesteps "
            "from a timestep CSV in the import folder, or with set_timesteps.\n"
            "4. add_components in batches. Put the components of one type in a CSV file in the "
            "import folder (a name column, then a column for each attribute) and pass it in "
            "files: write it with a script when you can run one, or use the user's own file as "
            "it stands when it already has that shape; otherwise send components inline. Then "
            "write_series for the time-varying values. Put "
            "the series of one type and attribute in one wide CSV or Parquet file in the import "
            "folder (a timestep column, then a column for each component) and pass it in files: "
            "write it with a script when you can run one, or use the user's own file as it "
            "stands when it already has that shape. Otherwise send values inline. Use a "
            "pattern only where the values truly repeat, such as a daily profile or a "
            "constant.\n"
            "5. list_components, and tell me what the network now holds against what the files "
            "held.",
            declared.guide.notes.get(BUILDING, ()),
        )

    @server.prompt(
        name="explain_solve",
        title="Explain a solve",
        description="Explain the results of a solved network: cost, what was built, what binds.",
    )
    def build_solve_explanation(project: str, network: str, version_id: str | None = None) -> str:
        declared = _find_version_framework(project, network, version_id)
        version = f"version {version_id}" if version_id else "its latest solved version"
        return _add_notes(
            f"Explain the solve of the network {network!r} in the project {project!r}, "
            f"{version}.\n\n"
            "1. list_runs for the network, and get_run for the run that wrote that version. If "
            "it did not succeed, say why from its failure and stop.\n"
            "2. get_results_summary for that version_id, and report what it answers.\n"
            "3. read_output_series and read_constraint_cells for what explains it: the prices, "
            "and the constraints that bind.\n"
            "4. show_chart for the dispatch and for the prices, each introduced before the call "
            "and explained after it.\n\n"
            "Name the version you report, and say if it is not the current one. Use the "
            "snapshot weightings and declared units; a null value is absent, not zero; a binding "
            "constraint can hold a dual of zero.",
            () if declared is None else declared.guide.notes.get(SOLVING, ()),
        )

    @server.prompt(
        name="import_network_file_prompt",
        title="Import a network file",
        description="Import a network file from the import folder, and report what changed.",
    )
    def build_file_import(file: str, framework: str, project: str) -> str:
        declared = _get_framework(framework)
        return _add_notes(
            f"Import {file} from {import_folder} into the project {project!r} as a "
            f"{declared.name} network.\n\n"
            "1. import_network_file, then get_import until it ends.\n"
            "2. If it failed, tell me each of its problems and what I could change in the file. "
            "Offer a change, and write no file until I answer.\n"
            "3. If it succeeded, get_network and list_components, and tell me what it holds. "
            "Tell me each of its warnings, and what I can no longer model or solve without "
            "what it left out.",
            declared.guide.notes.get(IMPORTING, ()),
        )


def _add_notes(text: str, notes: tuple[str, ...]) -> str:
    return f"{text}\n\n{' '.join(notes)}" if notes else text


def _get_framework(name: str) -> Framework:
    try:
        return Framework.get(name)
    except UnknownFrameworkError as error:
        _raise_refusal(str(error))


def _find_version_framework(project: str, network: str, version_id: str | None) -> Framework | None:
    """The framework of the version named, or of the current one; a network's framework can
    change between versions. None for a framework this server does not register, whose
    stored copy still loads."""
    try:
        record = (
            Project.build_default_factory()
            .get(project)
            .get_network_record(
                network, version_id=None if version_id is None else VersionId(version_id)
            )
        )
    except (ProjectNotFoundError, NetworkNotFoundError, VersionNotFoundError) as error:
        _raise_refusal(str(error))
    try:
        return Framework.get(record.framework_name)
    except UnknownFrameworkError:
        return None


def _raise_refusal(message: str) -> NoReturn:
    """A prompt's other exceptions reach the client as a bare "Error rendering prompt"."""
    raise MCPError(code=INVALID_PARAMS, message=message)
