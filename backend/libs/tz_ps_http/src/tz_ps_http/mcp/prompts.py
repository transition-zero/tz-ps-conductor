from __future__ import annotations

from pathlib import Path

from mcp.server import MCPServer
from tz_ps_models import Framework

from tz_ps_http.mcp.reference_resources import FRAMEWORKS_URI

_PYPSA = "PyPSA"


def add_prompts(server: MCPServer, import_folder: Path) -> None:
    @server.prompt(
        title="Build a network from CSV files",
        description="Build a PyPSA network in Conductor from CSV files in the import folder.",
    )
    def build_network_from_csvs(files: str, project: str | None = None) -> str:
        docs = _build_pypsa_docs_url()
        target = f"in the project {project!r}" if project else "in a new project"
        return (
            f"Build a PyPSA network {target} from these files in {import_folder}: {files}\n\n"
            f"1. Read {FRAMEWORKS_URI}/{_PYPSA}/component-types, then "
            f"{FRAMEWORKS_URI}/{_PYPSA}/component-types/<type> for each type you will add. Map "
            "each CSV column to a declared field, and check its unit and default there. Ask me "
            "about a column that maps to no field, or whose unit differs, before you write.\n"
            "2. Read the files and tell me which components and series you will build from them. "
            "Wait for me to agree.\n"
            "3. create_project if it does not exist, then create_network. Give it its timesteps "
            "from a timestep CSV in the import folder, or with set_timesteps.\n"
            "4. add_components in batches, then write_series for the time-varying values.\n"
            "5. list_components, and tell me what the network now holds against what the files "
            "held.\n\n"
            f"For what each component means in PyPSA, see {docs}user-guide/components/ and "
            f"{docs}user-guide/design/."
        )

    @server.prompt(
        title="Explain a solve",
        description="Explain the results of a solved network: cost, what was built, what binds.",
    )
    def explain_solve(project: str, network: str, version_id: str | None = None) -> str:
        docs = _build_pypsa_docs_url()
        version = f"version {version_id}" if version_id else "its latest solved version"
        return (
            f"Explain the solve of the network {network!r} in the project {project!r}, "
            f"{version}.\n\n"
            "1. list_runs for the network, and get_run for the run that wrote that version. If "
            "it did not succeed, say why from its failure and stop.\n"
            "2. get_results_summary for that version_id: the objective, the capacities built and "
            "the energy each carrier supplied.\n"
            "3. read_output_series and read_constraint_cells for what explains it: the marginal "
            "prices at the buses, and the custom and global constraints that bind.\n"
            "4. show_chart for the dispatch and for the prices, each introduced before the call "
            "and explained after it.\n\n"
            "Name the version you report, and say if it is not the current one. Use the "
            "snapshot weightings and declared units; a null value is absent, not zero; a binding "
            "constraint can hold a dual of zero.\n\n"
            f"For what the objective and the prices mean in PyPSA, see "
            f"{docs}user-guide/optimization/objective/ and "
            f"{docs}user-guide/optimization/energy-balance/."
        )

    @server.prompt(
        title="Import a network file",
        description="Import a PyPSA .nc file from the import folder, and report what changed.",
    )
    def import_network_file(file: str, project: str) -> str:
        docs = _build_pypsa_docs_url()
        return (
            f"Import {file} from {import_folder} into the project {project!r}.\n\n"
            "1. import_network_file, then get_import until it ends.\n"
            "2. If it failed, tell me why and what I could change in the file.\n"
            "3. If it succeeded, get_network and list_components, and tell me what it holds. "
            "If the timesteps or the investment periods changed, say what changed and what I "
            "can no longer model or solve.\n\n"
            f"For how PyPSA writes a network to a file, see {docs}user-guide/import-export/."
        )


def _build_pypsa_docs_url() -> str:
    """The docs of the PyPSA this server runs, so a client does not model against a newer one."""
    return f"https://docs.pypsa.org/v{Framework.get(_PYPSA).version}/"
