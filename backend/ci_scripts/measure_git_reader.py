"""Time a component save, a version load and a ref lookup on the git warehouse, with its
long-lived reader off, with the reader on, and with the reader and in-process writes on
(``storage.warehouse_settings.long_lived_reader`` and ``in_process_writes``).

Usage: ``uv run python ci_scripts/measure_git_reader.py [--components N] [--repeats R]
[--threads T] [--document-components D]``

Each setting gets a warehouse of its own under a temporary root, holding one network of N
generators. Each repeat saves one generator, loads the version that save wrote, which is not
yet parsed, and asks whether the network exists. The script prints one Markdown table of
the median and the 95th percentile of each, and the git processes one save starts.

It then reads the document of a network of D generators through one reader from T threads
at once, and the same number of times from one thread, so a reader shared by every request
thread shows whether its lock makes them wait on each other.
"""

from __future__ import annotations

import argparse
import statistics
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path
from typing import Any

from tz_ps_datawarehouse import ComponentsChange, PutComponent, StorageConfig, build_persistence
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.settings import GitSettings
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    Parameter,
    ParameterType,
    ProjectModel,
    SeriesSupport,
    ValueKind,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_testing.warehouses import build_warehouse_dependencies

_FRAMEWORK = "measure_git_reader"
_KEY = NetworkKey(project="acme", name="baseline")
_CAPABLE = frozenset({"p_nom"})


class _GeneratorFramework(Framework):
    @property
    def name(self) -> str:
        return _FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        p_nom = ParameterType(
            name="p_nom",
            framework_name=_FRAMEWORK,
            value_type=ValueType.FLOAT,
            series_support=SeriesSupport.NONE,
            display_name="p_nom",
            is_output_field=False,
            kind=AttributeKind.INPUT,
        )
        return (
            ComponentType(
                name="Generator",
                framework_name=_FRAMEWORK,
                url_token="generators",
                parameter_types=(p_nom,),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


def _build_generator(index: int, p_nom: float) -> ComponentModel:
    body: dict[str, Any] = {"carrier": "gas", "bus": f"bus {index % 97}"}
    generator = ComponentModel(name=f"generator {index:06d}", component_type="Generator", **body)
    generator.set_parameter(
        Parameter(attribute="p_nom", values=(p_nom,), value_kind=ValueKind.CONSTANT),
        capable=_CAPABLE,
    )
    return generator


def _build_networks(root: Path, components: int, settings: GitSettings) -> GitJsonNetworkWarehouse:
    storage = StorageConfig(root_path=str(root), warehouse_settings=settings)
    warehouse = build_persistence(build_warehouse_dependencies(storage)).warehouse
    warehouse.projects.create(ProjectModel(name=_KEY.project))
    network = NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name=_FRAMEWORK)
    for index in range(components):
        network.add_or_replace(_build_generator(index, 50.0))
    networks = warehouse.networks
    assert isinstance(networks, GitJsonNetworkWarehouse)
    networks.add(network, "create")
    return networks


def _count_git_processes(action: Callable[[], object]) -> int:
    started = 0
    real_build = _git._build_git_command

    def counting_build(args: list[str]) -> list[str]:
        nonlocal started
        started += 1
        return real_build(args)

    _git._build_git_command = counting_build
    try:
        action()
    finally:
        _git._build_git_command = real_build
    return started


def _time(action: Callable[[], object]) -> float:
    started = time.perf_counter()
    action()
    return time.perf_counter() - started


def _summarise(seconds: list[float]) -> str:
    ordered = sorted(seconds)
    p95 = ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))]
    return f"{statistics.median(ordered) * 1000:.0f} ms / {p95 * 1000:.0f} ms"


def _measure(root: Path, components: int, repeats: int, settings: GitSettings) -> dict[str, str]:
    networks = _build_networks(root, components, settings)
    saves: list[float] = []
    loads: list[float] = []
    lookups: list[float] = []

    def save(repeat: int) -> None:
        change = ComponentsChange(
            put_components=(PutComponent(_build_generator(0, 60.0 + repeat)),)
        )
        networks.update(_KEY, change, f"edit {repeat}")

    save(-1)
    processes = _count_git_processes(lambda: save(-2))
    for repeat in range(repeats):
        saves.append(_time(partial(save, repeat)))
        loads.append(_time(lambda: networks.get_version(_KEY)))
        lookups.append(_time(lambda: networks.exists(_KEY)))
    networks.stop()
    return {
        "component save": _summarise(saves),
        "load of a version just written": _summarise(loads),
        "ref lookup (exists)": _summarise(lookups),
        "git processes per save": str(processes),
    }


def _measure_contention(root: Path, components: int, threads: int) -> list[str]:
    networks = _build_networks(root, components, GitSettings())
    reader = networks.reads.reader
    assert reader is not None
    (current,) = [
        sha
        for ref, sha in _git.list_refs(root, f"{_git.REF_ROOT}/networks/")
        if ref.endswith("/current")
    ]
    (document,) = [
        entry.name
        for entry in _git.list_tree_entries(root, current)
        if entry.name.endswith(".json")
    ]
    revision = f"{current}:{document}"
    found = reader.read_object(revision)
    assert found is not None
    size = len(found.content)
    reads_per_thread = 10

    def read_many(count: int = reads_per_thread) -> None:
        for _ in range(count):
            reader.read_object(revision)

    serial = _time(partial(read_many, threads * reads_per_thread))

    def run_together() -> None:
        # Through futures, so a read that raises on a worker stops the run before a time
        # is printed for reads that never finished.
        with ThreadPoolExecutor(max_workers=threads) as pool:
            for future in [pool.submit(read_many) for _ in range(threads)]:
                future.result()

    together = _time(run_together)
    reads = threads * reads_per_thread
    fresh = _time(
        lambda: subprocess.run(
            _git._build_git_command(["cat-file", "-p", revision]),
            cwd=root,
            capture_output=True,
            check=True,
        )
    )
    networks.stop()
    return [
        f"- document: {size / 1_000_000:.1f} MB, {reads} reads through one reader",
        f"- one thread: {serial * 1000 / reads:.1f} ms a read",
        f"- {threads} threads at once: {together * 1000:.0f} ms in all, "
        f"{together * 1000 / reads:.1f} ms a read",
        f"- one fresh `git cat-file -p` of the same document: {fresh * 1000:.0f} ms",
    ]


def main(arguments: list[str]) -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--components", type=int, default=2000)
    parser.add_argument("--repeats", type=int, default=20)
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--document-components", type=int, default=15_000)
    parsed = parser.parse_args(arguments)
    Framework.register(_GeneratorFramework())
    settings = {
        "reader off, writes off": GitSettings(long_lived_reader=False, in_process_writes=False),
        "reader on, writes off": GitSettings(in_process_writes=False),
        "reader on, writes on": GitSettings(),
    }
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as scratch:
        measured = {
            label: _measure(
                Path(scratch) / f"setting {index}", parsed.components, parsed.repeats, chosen
            )
            for index, (label, chosen) in enumerate(settings.items())
        }
        contention = _measure_contention(
            Path(scratch) / "threads", parsed.document_components, parsed.threads
        )
    print(f"{parsed.components} generators, {parsed.repeats} repeats, median / p95\n")
    print("| | " + " | ".join(measured) + " |")
    print("| --- |" + " --- |" * len(measured))
    for name in next(iter(measured.values())):
        print(f"| {name} | " + " | ".join(row[name] for row in measured.values()) + " |")
    print()
    print("\n".join(contention))


if __name__ == "__main__":
    main(sys.argv[1:])
