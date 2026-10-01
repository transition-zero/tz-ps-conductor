from __future__ import annotations

from contextlib import suppress

from tz_ps_models import Parameter
from tz_ps_pypsa import FRAMEWORK_NAME

from tz_ps_composer import Network, Project

SAMPLE_PROJECT = "sample"
SAMPLE_NETWORK = "dispatch"
_SAMPLE_DESCRIPTION = "A sample project to explore Composer"


def seed() -> bool:
    """Answers False, having written nothing, when the sample project already exists, even
    one that has lost its network."""
    if any(project.name == SAMPLE_PROJECT for project in Project.list_projects()):
        return False
    network = build_sample_network()
    project = Project.create(SAMPLE_PROJECT, _SAMPLE_DESCRIPTION)
    try:
        project.save_network(network, title="Seed the sample network")
    except Exception:
        with suppress(Exception):
            project.delete()
        raise
    return True


def build_sample_network() -> Network:
    """Frameworks must be discovered first; `Project.list_projects` does that."""
    network = Network(name=SAMPLE_NETWORK, framework=FRAMEWORK_NAME)
    network.timesteps = ("t0", "t1", "t2")
    network.add_component("Bus", "bus").add_component("Load", "demand", bus="bus", p_set=95.0)
    network.add_component("Generator", "cheap", bus="bus", p_nom=100.0, marginal_cost=10.0)
    network.add_component("Generator", "backup", bus="bus", p_nom=100.0, marginal_cost=100.0)
    cheap = network.find_component("Generator", "cheap")
    assert cheap is not None  # added above
    network.set_parameter(cheap, Parameter(attribute="p_max_pu", values=(0.9, 0.5, 0.2)))
    return network
