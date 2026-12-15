from __future__ import annotations

import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import tz_ps_pypsa
from mcp.types import CallToolResult, TextContent
from tz_ps_http.mcp.config import DEFAULT_MAX_RESPONSE_BYTES
from tz_ps_http.mcp.result_tools import MAX_NAMED_ROWS, MAX_TIMESTEP_PAGE
from tz_ps_models import CustomConstraint

from tz_ps_conductor import Network, Project

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "iberia", "network": "year"}
_HOURS = 8_760
_GENERATORS = 240
_P_MAX_PU = {"component_type": "Generator", "attribute": "p_max_pu"}


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


def _size(result: CallToolResult) -> int:
    assert not result.is_error, _text(result)
    return len(_text(result).encode())


def _name(index: int) -> str:
    return f"generator-{index:03d}"


@pytest.fixture
def year_network() -> tuple[str, str]:
    """A year of hours and 240 generators that each hold a series, saved two times: the
    second version holds other values for every series, other weightings, and one
    constraint more."""
    rng = np.random.default_rng(0)
    built = Network(name="year", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = [f"2030-{hour:05d}" for hour in range(_HOURS)]
    built.add_component("Bus", "madrid")
    for index in range(_GENERATORS):
        built.add_component(
            "Generator", _name(index), bus="madrid", p_max_pu=rng.random(_HOURS).tolist()
        )
    built.snapshot_weightings = {"objective": rng.random(_HOURS).tolist()}
    built.constraints = [
        CustomConstraint(
            name=f"cap-{index:03d}",
            expression=f"sum(Generator.p_nom) <= {index + 1}",
            description="x" * 200,
        )
        for index in range(_GENERATORS)
    ]
    owner = Project.create("iberia")
    first = owner.save_network(built, title="create network").version_id
    for index in range(_GENERATORS):
        built.update_component("Generator", _name(index), set={"p_max_pu": rng.random(_HOURS)})
    built.snapshot_weightings = {"objective": rng.random(_HOURS).tolist()}
    second = owner.save_network(built, title="change every series").version_id
    return str(first), str(second)


def test_no_new_answer_on_a_year_of_240_generators_is_over_the_default_cap(
    call_tool: CallTool,
    year_network: tuple[str, str],
    import_folder: Path,
) -> None:
    # Arrange
    first, second = year_network
    names = [_name(index) for index in range(MAX_NAMED_ROWS)]
    current = {**_NETWORK, "expected_version_id": second}

    # Act
    exported = call_tool("export_series", {**_NETWORK, **_P_MAX_PU})
    shutil.copyfile(_content(exported)["path"], import_folder / "p_max_pu.csv")
    sizes = {
        "list_constraints": _size(call_tool("list_constraints", {**_NETWORK, "limit": 200})),
        "read_input_series": _size(
            call_tool(
                "read_input_series",
                {**_NETWORK, **_P_MAX_PU, "component_names": names, "limit": 150},
            )
        ),
        "read_timesteps": _size(
            call_tool("read_timesteps", {**_NETWORK, "limit": MAX_TIMESTEP_PAGE})
        ),
        "export_series": _size(exported),
        "write_series": _size(
            call_tool(
                "write_series",
                {
                    **current,
                    "files": [
                        {"path": "p_max_pu.csv", "type": "Generator", "attribute": "p_max_pu"}
                    ],
                },
            )
        ),
        "update_constraints": _size(
            call_tool("update_constraints", {**current, "remove": ["cap-000"]})
        ),
        "compare_versions": _size(
            call_tool(
                "compare_versions",
                {
                    **_NETWORK,
                    "from_version_id": first,
                    "to_version_id": second,
                    "limit": 200,
                    "series_values": {"type": "Generator", "attribute": "p_max_pu"},
                },
            )
        ),
    }

    # Assert
    assert max(sizes.values()) <= DEFAULT_MAX_RESPONSE_BYTES, sizes
    assert min(sizes.values()) > 0, sizes
