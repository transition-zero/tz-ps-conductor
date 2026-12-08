from __future__ import annotations

from pathlib import Path
from typing import NoReturn

from mcp.server import MCPServer
from mcp.shared.exceptions import MCPError
from mcp.types import INVALID_PARAMS
from tz_ps_models import Framework, UnknownFrameworkError

from tz_ps_conductor import NetworkNotFoundError, Project, ProjectNotFoundError
from tz_ps_http.mcp.reference_resources import FRAMEWORKS_URI


def add_prompts(server: MCPServer, import_folder: Path) -> None:
    """Each prompt names no framework itself: it adds the notes of the network's framework
    guide for its workflow, so a framework package adds its own material."""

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
            "4. add_components in batches, then write_series for the time-varying values.\n"
            "5. list_components, and tell me what the network now holds against what the files "
            "held.",
            declared.guide.building,
        )

    @server.prompt(
        name="explain_solve",
        title="Explain a solve",
        description="Explain the results of a solved network: cost, what was built, what binds.",
    )
    def build_solve_explanation(project: str, network: str, version_id: str | None = None) -> str:
        declared = _find_network_framework(project, network)
        version = f"version {version_id}" if version_id else "its latest solved version"
        return _add_notes(
            f"Explain the solve of the network {network!r} in the project {project!r}, "
            f"{version}.\n\n"
            "1. list_runs for the network, and get_run for the run that wrote that version. If "
            "it did not succeed, say why from its failure and stop.\n"
            "2. get_results_summary for that version_id: the objective, the capacities built and "
            "the energy each carrier supplied.\n"
            "3. read_output_series and read_constraint_cells for what explains it: the prices, "
            "and the constraints that bind.\n"
            "4. show_chart for the dispatch and for the prices, each introduced before the call "
            "and explained after it.\n\n"
            "Name the version you report, and say if it is not the current one. Use the "
            "snapshot weightings and declared units; a null value is absent, not zero; a binding "
            "constraint can hold a dual of zero.",
            () if declared is None else declared.guide.solving,
        )

    @server.prompt(
        title="Import a network file",
        description="Import a network file from the import folder, and report what changed.",
    )
    def import_network_file(file: str, framework: str, project: str) -> str:
        declared = _get_framework(framework)
        return _add_notes(
            f"Import {file} from {import_folder} into the project {project!r} as a "
            f"{declared.name} network.\n\n"
            "1. import_network_file, then get_import until it ends.\n"
            "2. If it failed, tell me why and what I could change in the file.\n"
            "3. If it succeeded, get_network and list_components, and tell me what it holds. "
            "If the timesteps or the investment periods changed, say what structure was lost "
            "and what I can no longer model or solve.",
            declared.guide.importing,
        )


def _add_notes(text: str, notes: tuple[str, ...]) -> str:
    return f"{text}\n\n{' '.join(notes)}" if notes else text


def _get_framework(name: str) -> Framework:
    try:
        return Framework.get(name)
    except UnknownFrameworkError as error:
        _raise_refusal(str(error))


def _find_network_framework(project: str, network: str) -> Framework | None:
    """None for a network on a framework this server does not register, whose stored
    copy still loads."""
    try:
        record = Project.build_default_factory().get(project).get_network_record(network)
    except (ProjectNotFoundError, NetworkNotFoundError) as error:
        _raise_refusal(str(error))
    try:
        return Framework.get(record.framework_name)
    except UnknownFrameworkError:
        return None


def _raise_refusal(message: str) -> NoReturn:
    """A prompt's other exceptions reach the client as a bare "Error rendering prompt"."""
    raise MCPError(code=INVALID_PARAMS, message=message)
