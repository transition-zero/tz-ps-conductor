"""No workflow step may write a network version; only the built-in ``save`` step does.

The base network of a study must be the same at the end of a run as at the start, so a
second run gives the same answer. #478 finding 8 saw a study start from the output of its
own earlier run.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import pytest

from tz_ps_conductor import Network, NetworkSaveRefusedError, Project
from tz_ps_conductor.save_refusal import set_save_refusal, validate_save_is_allowed

_REASON = "a workflow step changes the network it received; only the save step writes a version"


@pytest.fixture
def saved_network(isolated_home: Path, registered_frameworks: None) -> Network:
    Project.create("Demo")
    net = Network(name="one-bus", framework="pypsa")
    net.project_name = "Demo"
    net.set_timesteps(["t0", "t1"]).add_component("Bus", "bus")
    net.save(title="v1")
    return Project.get("Demo").get_network("one-bus")


def test_a_save_lands_while_no_refusal_is_set(saved_network: Network) -> None:
    saved_network.add_component("Bus", "second")

    version = saved_network.save(title="v2")

    assert version.version_number == 2


def test_a_network_save_is_refused_while_a_reason_is_set(saved_network: Network) -> None:
    saved_network.add_component("Bus", "second")

    with set_save_refusal(_REASON), pytest.raises(NetworkSaveRefusedError) as refusal:
        saved_network.save(title="v2")

    assert _REASON in str(refusal.value)


def test_a_project_save_is_refused_while_a_reason_is_set(saved_network: Network) -> None:
    """A step that reaches through its network to the project must not get past the
    refusal either."""
    saved_network.add_component("Bus", "second")

    with set_save_refusal(_REASON), pytest.raises(NetworkSaveRefusedError):
        Project.get("Demo").save_network(saved_network, title="v2")


def test_the_refused_save_leaves_the_version_where_it_was(saved_network: Network) -> None:
    saved_network.add_component("Bus", "second")

    with set_save_refusal(_REASON), pytest.raises(NetworkSaveRefusedError):
        saved_network.save(title="v2")

    assert Project.get("Demo").get_network_record("one-bus").version.version_number == 1


def test_clearing_the_reason_lets_a_save_land_again(saved_network: Network) -> None:
    """The built-in save step writes its version from inside a step, where the refusal is
    set."""
    saved_network.add_component("Bus", "second")

    with set_save_refusal(_REASON), set_save_refusal(None):
        version = saved_network.save(title="v2")

    assert version.version_number == 2


def test_the_reason_goes_back_when_the_block_ends(saved_network: Network) -> None:
    with set_save_refusal(_REASON):
        with set_save_refusal(None):
            validate_save_is_allowed()
        with pytest.raises(NetworkSaveRefusedError):
            validate_save_is_allowed()

    validate_save_is_allowed()


def test_restoring_an_earlier_version_is_refused_while_a_reason_is_set(
    saved_network: Network,
) -> None:
    """A step reaches Project through ``net.project``, and a restore writes a new current
    version, so the base would move without this guard."""
    saved_network.add_component("Bus", "second")
    saved_network.save(title="v2")
    project = Project.get("Demo")
    first = project.list_versions("one-bus")[0].version_id

    with set_save_refusal(_REASON), pytest.raises(NetworkSaveRefusedError):
        project.restore_version("one-bus", first)

    assert project.get_network_record("one-bus").version.version_number == 2


def test_restoring_the_current_version_writes_nothing_and_is_allowed(
    saved_network: Network,
) -> None:
    """A restore of the current version writes nothing, so the guard must not refuse it."""
    project = Project.get("Demo")
    current = project.get_network_record("one-bus").version.version_id

    with set_save_refusal(_REASON):
        answered = project.restore_version("one-bus", current)

    assert answered.version_id == current


def test_every_project_writer_that_moves_the_version_is_refused(saved_network: Network) -> None:
    """Each of these writes a new current version, so a step must reach none of them."""
    project = Project.get("Demo")
    before = project.get_network_record("one-bus").version.version_number

    calls: tuple[Callable[[], object], ...] = (
        lambda: project.update_constraints("one-bus", [], title="constraints"),
        lambda: project.update_derived_values("one-bus", [], title="derived"),
        lambda: project.slice_timesteps("one-bus", ["t0"], title="sliced"),
    )
    with set_save_refusal(_REASON):
        for call in calls:
            with pytest.raises(NetworkSaveRefusedError):
                call()

    assert project.get_network_record("one-bus").version.version_number == before
