from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest

from tests.acceptance.support.alias import Aliases, build_aliases
from tests.acceptance.support.server import ConductorServer, build_server_client

# pytest rewrites the asserts of a module its `test_*.py` pattern names, and these modules
# are not named so; without this a failed check shows no values. Each module is named, as
# the package itself is already imported and cannot be rewritten.
pytest.register_assert_rewrite(
    *(
        f"tests.contract.{path.stem}"
        for path in Path(__file__).parent.glob("*.py")
        if path.name != "conftest.py"
    )
)


def pytest_collect_file(file_path: Path, parent: pytest.Collector) -> pytest.Module | None:
    """A contract module is named for its route family, as `snapshot_weightings.py`, so
    pytest's `test_*.py` pattern would not collect it. A `test_*.py` module here is
    collected by that pattern already."""
    if file_path.suffix != ".py" or file_path.name == "conftest.py":
        return None
    if file_path.name.startswith("test_"):
        return None
    return pytest.Module.from_parent(parent, path=file_path)


@pytest.fixture
def client(conductor_server: ConductorServer) -> Iterator[httpx.Client]:
    with build_server_client(f"{conductor_server.url}api") as client:
        yield client


@pytest.fixture
def aliases(request: pytest.FixtureRequest) -> Aliases:
    return build_aliases(request.config)
