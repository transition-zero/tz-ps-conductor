import importlib
import sys
from collections.abc import Callable, Iterator, Mapping
from contextlib import ExitStack
from pathlib import Path

import httpx2
import pytest
from fastapi.testclient import TestClient

from tests.acceptance.support.alias import Aliases, build_aliases
from tests.acceptance.support.server import ConductorServer, build_server_client
from tests.steps.api_client import build_client_on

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
def client(conductor_server: ConductorServer) -> Iterator[httpx2.Client]:
    with build_server_client(f"{conductor_server.url}api") as client:
        yield client


@pytest.fixture
def in_process_client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    """The app in this process, for a test that must change a module global the route reads
    between two requests. Every other test takes ``client``, the served app."""
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, default_storage)


@pytest.fixture
def aliases(request: pytest.FixtureRequest) -> Aliases:
    return build_aliases(request.config)


InstallStepPackage = Callable[[str, Mapping[str, str], Mapping[str, str]], None]


@pytest.fixture
def install_step_package(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[InstallStepPackage]:
    """Installs a distribution as pip leaves one, and makes the next registry read in this
    process discover the steps again."""
    site = tmp_path / "site-packages"
    site.mkdir()
    monkeypatch.syspath_prepend(str(site))
    written: list[str] = []

    def install(name: str, modules: Mapping[str, str], entry_points: Mapping[str, str]) -> None:
        for module, source in modules.items():
            (site / f"{module}.py").write_text(source, encoding="utf-8")
            written.append(module)
        metadata = site / f"{name.replace('-', '_')}-1.0.dist-info"
        metadata.mkdir()
        (metadata / "METADATA").write_text(
            f"Metadata-Version: 2.1\nName: {name}\nVersion: 1.0\n", encoding="utf-8"
        )
        lines = [f"{entry} = {module}" for entry, module in entry_points.items()]
        (metadata / "entry_points.txt").write_text(
            "\n".join(["[tz_ps_workflow.steps]", *lines, ""]), encoding="utf-8"
        )
        importlib.invalidate_caches()
        monkeypatch.setattr("tz_ps_workflow._registry._announced", None)
        monkeypatch.setattr("tz_ps_workflow._registry._discovered", None)

    yield install
    # A module left in sys.modules keeps this folder as its path, so a later test reads it.
    for module in written:
        sys.modules.pop(module, None)
