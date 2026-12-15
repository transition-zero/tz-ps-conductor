"""Frameworks reach the conductor by entry point, never by name.

A network names its framework as a string and the model resolves it from a
registry. Nothing above the framework layer may import a framework package -
import-linter forbids it - so something has to put them in that registry, and
importing them by name is exactly what the contracts exist to prevent.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from tests.support.waits import TIMEOUT_SECONDS

_BACKEND = Path(__file__).parents[1]

# The pytest process has tz_ps_pypsa imported and registered already, so a check about a
# process that never imported it has to run in a child. The prelude lets a child replace
# the frameworks entry point group before its first lookup, and leaves every other group
# real: logging_config and the network file format discovery read their own groups.
_PRELUDE = textwrap.dedent(
    """
    import importlib.metadata
    import sys

    _real_entry_points = importlib.metadata.entry_points
    _group_overrides = {}

    def _entry_points(**kwargs):
        if kwargs.get("group") in _group_overrides:
            return _group_overrides[kwargs["group"]]
        return _real_entry_points(**kwargs)

    importlib.metadata.entry_points = _entry_points

    class _Plugin:
        def __init__(self, name, load):
            self.name = name
            self.value = f"{name}_pkg.plugin:Framework"
            self._load = load

        def load(self):
            return self._load()

    def _use_frameworks(*plugins):
        _group_overrides["tz_ps_conductor.frameworks"] = list(plugins)

    def _real_frameworks():
        return list(_real_entry_points(group="tz_ps_conductor.frameworks"))

    def _stub_framework(framework_name):
        from tz_ps_models import ComponentModel
        from tz_ps_models.framework import Framework

        class _Stub(Framework):
            @property
            def name(self):
                return framework_name

            def build_component(self, data):
                return ComponentModel(**data)

        return _Stub()

    def _assert_no_framework_imported():
        assert "tz_ps_pypsa" not in sys.modules, "tz_ps_pypsa was imported before the lookup"
    """
)


def _in_a_fresh_process(code: str, config: dict[str, object] | Path | None = None) -> str:
    # TZ_PS_CONDUCTOR_CONFIG takes either JSON or a path to a JSON file.
    raw = str(config) if isinstance(config, Path) else json.dumps(config or {})
    env = {**os.environ, "TZ_PS_CONDUCTOR_CONFIG": raw}
    result = subprocess.run(
        [sys.executable, "-c", _PRELUDE + textwrap.dedent(code)],
        capture_output=True,
        text=True,
        cwd=_BACKEND,
        env=env,
        timeout=TIMEOUT_SECONDS,
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def _logging_to(log_file: Path) -> dict[str, object]:
    return {"logging": {"file": {"path": str(log_file), "level": "INFO"}}}


def _lines_at(level: str, log_file: Path) -> list[str]:
    text = log_file.read_text() if log_file.exists() else ""
    return [line for line in text.splitlines() if f" {level} " in line]


def test_every_installed_framework_is_registered_by_the_composition_root() -> None:
    # Without this a default resolves through a fallback that declares nothing,
    # and a network reads as holding no values at all.
    registered = _in_a_fresh_process(
        "from tz_ps_conductor.dependencies import discover_frameworks; "
        "discover_frameworks(); "
        "from tz_ps_models.framework import Framework; "
        "print(sorted(Framework.list_framework_names()))"
    )
    assert "PyPSA" in registered


def test_every_installed_framework_counts_energy_and_money_by_a_weighting_it_declares() -> None:
    _in_a_fresh_process(
        """
        import tz_ps_conductor.dependencies
        from tz_ps_models.framework import Framework

        frameworks = Framework.list_frameworks()
        assert frameworks, "no framework was discovered"
        for framework in frameworks:
            allowed = (None, *framework.snapshot_weighting_names)
            for name in (framework.energy_weighting_name, framework.money_weighting_name):
                assert name in allowed, f"{framework.name} does not declare {name!r}"
        """
    )


def test_the_conductor_still_names_no_framework_package() -> None:
    # The discovery is by entry point precisely so this stays true.
    found = subprocess.run(
        ["git", "grep", "-l", "tz_ps_pypsa", "--", "src"],
        cwd=_BACKEND,
        capture_output=True,
        text=True,
    ).stdout.split()
    assert found == [], f"named by: {found}"


def test_the_models_package_loads_no_entry_points() -> None:
    # The registry only calls the discovery the conductor sets. Loading entry points in
    # tz_ps_models would put framework knowledge in the lowest layer.
    found = subprocess.run(
        ["git", "grep", "-lE", r"tz_ps_conductor\.frameworks|entry_points", "--"]
        + ["libs/tz_ps_models/src"],
        cwd=_BACKEND,
        capture_output=True,
        text=True,
    ).stdout.split()
    assert found == [], f"named by: {found}"


def test_a_named_framework_builds_typed_components_without_an_import() -> None:
    _in_a_fresh_process(
        """
        from tz_ps_conductor import InvalidComponentAttributesError, Network

        _assert_no_framework_imported()
        network = Network(name="n", framework="pypsa")
        wind = network.add_component("Generator", "wind", bus="b0", p_nom=100.0).find_component(
            "Generator", "wind"
        )
        assert type(wind).__name__ == "Generator", type(wind)
        assert type(wind).__module__.startswith("tz_ps_pypsa"), type(wind).__module__
        assert wind.p_nom == 100.0
        try:
            network.add_component("Generator", "gust", bus="b0", p_nom="not a number")
        except InvalidComponentAttributesError as refused:
            assert "p_nom" in str(refused), refused
        else:
            raise AssertionError("a bad p_nom was accepted")
        """
    )


def test_an_installed_framework_is_registered_without_an_import() -> None:
    _in_a_fresh_process(
        """
        from tz_ps_conductor import Network

        _assert_no_framework_imported()
        network = Network(name="n", framework="pypsa")
        assert network.has_registered_framework is True
        assert network.framework.name == "PyPSA"
        assert Network(name="m", framework="PyPSA").has_registered_framework is True
        """
    )


def test_frameworks_are_discovered_once_however_many_lookups_follow() -> None:
    _in_a_fresh_process(
        """
        calls = []

        def _counted():
            calls.append(1)
            return _stub_framework("counted")

        _use_frameworks(_Plugin("counted", lambda: _counted))
        from tz_ps_conductor import Network
        from tz_ps_models.framework import Framework

        for index in range(3):
            network = Network(name=f"c{index}", framework="counted")
            assert network.has_registered_framework is True
            assert network.framework.name == "counted"
        for _ in range(2):
            assert Framework.is_registered("acme-fw") is False
        assert len(calls) == 1, calls
        """
    )


def test_a_lookup_made_while_discovery_runs_waits_for_it() -> None:
    _in_a_fresh_process(
        """
        import threading

        entered = threading.Event()
        release = threading.Event()
        calls = []

        def _slow():
            calls.append(1)
            entered.set()
            release.wait()
            return _stub_framework("slow")

        _use_frameworks(_Plugin("slow", lambda: _slow))
        from tz_ps_conductor import Network

        answers = {}
        errors = []

        def _look(key):
            try:
                answers[key] = Network(name=key, framework="slow").has_registered_framework
            except Exception as error:
                errors.append(error)

        one = threading.Thread(target=_look, args=("one",))
        one.start()
        assert entered.wait(10), "no lookup started discovery"
        two = threading.Thread(target=_look, args=("two",))
        two.start()
        # Long enough for a second lookup that did not wait to finish with False.
        two.join(0.5)
        release.set()
        one.join()
        two.join()
        assert errors == [], errors
        assert answers == {"one": True, "two": True}, answers
        assert len(calls) == 1, calls
        """
    )


@pytest.mark.parametrize(
    "check",
    [
        'assert Framework.get("pypsa").name == "PyPSA"',
        'assert Framework.is_registered("pypsa") is True',
        'assert "PyPSA" in Framework.list_framework_names()',
        'assert NetworkModel(name="n", framework_name="pypsa").framework.name == "PyPSA"',
    ],
)
def test_a_registry_read_with_no_network_finds_an_installed_framework(check: str) -> None:
    _in_a_fresh_process(
        f"""
        import tz_ps_conductor
        from tz_ps_models import NetworkModel
        from tz_ps_models.framework import Framework

        _assert_no_framework_imported()
        {check}
        """
    )


def test_importing_or_loading_a_network_by_framework_name_discovers_the_framework(
    tmp_path: Path,
) -> None:
    import pypsa

    path = tmp_path / "one_bus.nc"
    source = pypsa.Network()
    source.add("Bus", "b0", v_nom=110.0)
    source.export_to_netcdf(str(path))

    _in_a_fresh_process(
        """
        import pypsa
        from tz_ps_conductor import Network

        source = pypsa.Network()
        source.add("Bus", "b0", v_nom=110.0)
        _assert_no_framework_imported()
        imported = Network.import_network("pypsa", source)
        assert imported.framework.name == "PyPSA"
        bus = imported.find_component("Bus", "b0")
        assert type(bus).__name__ == "Bus", type(bus)
        """
    )
    # The real loader imports tz_ps_pypsa, which registers the framework without any
    # discovery, so the load half needs a loader that reads with pypsa alone.
    _in_a_fresh_process(
        f"""
        import pypsa
        from tz_ps_ports import NetworkFileReader

        class _PyPSAOnly(NetworkFileReader):
            format = "pypsa-netcdf"
            framework = "PyPSA"
            title = "PyPSA NetCDF"
            file_extension = ".nc"
            is_self_contained = True

            def read(self, path):
                return pypsa.Network(str(path))

        _group_overrides["tz_ps_conductor.network_file_formats"] = [
            _Plugin("pypsa-netcdf", lambda: _PyPSAOnly)
        ]
        from tz_ps_conductor import Network

        _assert_no_framework_imported()
        loaded = Network.load_network_file("pypsa", {str(path)!r})
        bus = loaded.find_component("Bus", "b0")
        assert type(bus).__name__ == "Bus", type(bus)
        """
    )


def test_a_plugin_that_reads_the_registry_while_it_loads_does_not_start_discovery_again() -> None:
    _in_a_fresh_process(
        """
        from tz_ps_models.framework import Framework

        calls = []

        def _curious():
            calls.append(1)
            Framework.is_registered("curious")
            return _stub_framework("curious")

        _use_frameworks(_Plugin("curious", lambda: _curious))
        from tz_ps_conductor import Network

        assert Network(name="n", framework="curious").has_registered_framework is True
        assert len(calls) == 1, calls
        """
    )


def test_a_plugin_that_fails_to_load_is_logged_and_skipped(tmp_path: Path) -> None:
    log_file = tmp_path / "conductor.log"
    _in_a_fresh_process(
        """
        def _broken():
            raise RuntimeError("boom")

        _use_frameworks(_Plugin("broken", _broken), *_real_frameworks())
        from tz_ps_conductor import Network

        network = Network(name="n", framework="pypsa")
        wind = network.add_component("Generator", "wind", bus="b0", p_nom=100.0).find_component(
            "Generator", "wind"
        )
        assert type(wind).__name__ == "Generator", type(wind)
        assert type(wind).__module__.startswith("tz_ps_pypsa"), type(wind).__module__
        """,
        config=_logging_to(log_file),
    )
    errors = _lines_at("ERROR", log_file)
    assert len(errors) == 1, errors
    assert "broken" in errors[0]
    assert "RuntimeError: boom" in log_file.read_text()


def test_the_conductor_works_with_no_framework_installed(tmp_path: Path) -> None:
    log_file = tmp_path / "conductor.log"
    _in_a_fresh_process(
        """
        import importlib.abc

        class _Uninstalled(importlib.abc.MetaPathFinder):
            refused = {"tz_ps_pypsa", "tz_ps_files_pypsa", "tz_ps_solver_pypsa"}

            def find_spec(self, name, path=None, target=None):
                if name.partition(".")[0] in self.refused:
                    raise ModuleNotFoundError(f"No module named {name!r}", name=name)
                return None

        sys.meta_path.insert(0, _Uninstalled())
        _use_frameworks()
        from tz_ps_conductor import Network
        from tz_ps_models import ComponentModel, NetworkModel
        from tz_ps_models.errors import UnknownFrameworkError

        try:
            Network(name="n", framework="pypsa")
        except UnknownFrameworkError:
            pass
        else:
            raise AssertionError("a network was built on a framework nothing registers")
        network = Network.parse_model(NetworkModel(name="n", framework_name="pypsa"))
        assert network.has_registered_framework is False
        wind = network.add_component("Generator", "wind", p_nom=100.0).find_component(
            "Generator", "wind"
        )
        assert type(wind) is ComponentModel, type(wind)
        assert wind.component_type == "Generator"
        assert wind.metadata["p_nom"] == 100.0
        Network.parse_model(NetworkModel(name="m", framework_name="pypsa")).add_component(
            "Bus", "zone_1"
        )
        """,
        config=_logging_to(log_file),
    )
    warnings = _lines_at("WARNING", log_file)
    assert len(warnings) == 1, warnings
    assert "no framework packages found under 'tz_ps_conductor.frameworks'" in warnings[0]


def test_a_framework_registered_by_hand_sits_beside_the_discovered_ones(tmp_path: Path) -> None:
    log_file = tmp_path / "conductor.log"
    _in_a_fresh_process(
        """
        from tz_ps_models.framework import Framework

        hand = _stub_framework("hand-fw")
        Framework.register(hand)
        from tz_ps_conductor import Network

        by_hand = Network(name="h", framework="hand-fw")
        on_pypsa = Network(name="p", framework="pypsa")
        late = _stub_framework("late-fw")
        Framework.register(late)
        after = Network(name="l", framework="late-fw")
        for network in (by_hand, on_pypsa, after):
            assert network.has_registered_framework is True, network.name
        assert by_hand.framework is hand
        assert after.framework is late
        wind = on_pypsa.add_component("Generator", "wind", bus="b0", p_nom=100.0).find_component(
            "Generator", "wind"
        )
        assert type(wind).__name__ == "Generator", type(wind)
        """,
        config=_logging_to(log_file),
    )
    assert _lines_at("ERROR", log_file) == []


def test_discovery_does_not_replace_a_framework_registered_by_hand(tmp_path: Path) -> None:
    log_file = tmp_path / "conductor.log"
    _in_a_fresh_process(
        """
        from tz_ps_models.framework import Framework

        stub = _stub_framework("PyPSA")
        Framework.register(stub)
        from tz_ps_conductor import Network

        assert Network(name="n", framework="pypsa").framework is stub
        assert Framework.list_framework_names().count("PyPSA") == 1
        """,
        config=_logging_to(log_file),
    )
    assert _lines_at("ERROR", log_file) == []


@pytest.mark.parametrize(
    "config",
    [
        {"warehouse": {}},
        {"logging": {"console_level": "LOUD"}},
        "a log file whose directory is a file",
        "a config file that is not UTF-8",
    ],
    ids=[
        "an-invalid-section",
        "an-invalid-logging-section",
        "an-unopenable-log-file",
        "a-config-file-that-is-not-utf8",
    ],
)
def test_a_registry_read_with_a_bad_config_still_finds_an_installed_framework(
    config: dict[str, object] | str, tmp_path: Path
) -> None:
    settings: dict[str, object] | Path
    if config == "a log file whose directory is a file":
        # Portable, unlike a path under /dev/null, which Windows treats as a folder.
        not_a_directory = tmp_path / "not-a-directory"
        not_a_directory.write_text("")
        settings = {"logging": {"file": {"path": str(not_a_directory / "conductor.log")}}}
    elif isinstance(config, str):
        settings = tmp_path / "config.json"
        settings.write_bytes(b"\xff\xfe{}")
    else:
        settings = config
    _in_a_fresh_process(
        """
        import logging

        records = []

        class _Collect(logging.Handler):
            def emit(self, record):
                records.append(record)

        logging.getLogger().addHandler(_Collect())
        import tz_ps_conductor
        from tz_ps_conductor import InvalidConfigError
        from tz_ps_conductor.dependencies import get_warehouse
        from tz_ps_models.framework import Framework

        assert Framework.is_registered("pypsa") is True
        assert Framework.is_registered("pypsa") is True
        warnings = [r for r in records if "without the configured logging" in r.getMessage()]
        assert len(warnings) == 1, [r.getMessage() for r in records]
        try:
            get_warehouse()
        except (InvalidConfigError, OSError):
            pass
        else:
            raise AssertionError("get_warehouse accepted the bad config")
        """,
        config=settings,
    )


def test_a_loaded_network_on_an_unknown_framework_builds_generic_components() -> None:
    _in_a_fresh_process(
        """
        from tz_ps_conductor import InvalidComponentAttributesError, Network
        from tz_ps_models import ComponentModel, NetworkModel
        from tz_ps_models.errors import UnknownFrameworkError

        _assert_no_framework_imported()
        try:
            Network(name="n", framework="acme-fw")
        except UnknownFrameworkError:
            pass
        else:
            raise AssertionError("a network was built on a framework nothing registers")
        network = Network.parse_model(NetworkModel(name="n", framework_name="acme-fw"))
        assert network.has_registered_framework is False
        try:
            network.framework
        except UnknownFrameworkError as refused:
            assert "not registered" in str(refused), refused
        else:
            raise AssertionError("an unknown framework resolved")
        bus = network.add_component("Bus", "zone_1", v_nom=110.0).find_component("Bus", "zone_1")
        assert type(bus) is ComponentModel, type(bus)
        assert bus.metadata["v_nom"] == 110.0
        try:
            network.add_component("Bus", "zone_2", tags=["a", "b"])
        except InvalidComponentAttributesError as refused:
            assert "Invalid component attributes" in str(refused), refused
        else:
            raise AssertionError("a list attribute was accepted")
        """
    )


def test_get_warehouse_still_registers_every_installed_framework(tmp_path: Path) -> None:
    # Reads the registry dict itself: a registry read would discover on its own and
    # could not tell whether get_warehouse did.
    _in_a_fresh_process(
        """
        from tz_ps_conductor.dependencies import get_warehouse
        from tz_ps_models import framework

        get_warehouse()
        assert "pypsa" in framework._frameworks, list(framework._frameworks)
        """,
        config={"storage": {"root_path": str(tmp_path / "storage")}},
    )


def test_the_discovery_setting_survives_clear_dependencies() -> None:
    _in_a_fresh_process(
        """
        from tz_ps_conductor import Network
        from tz_ps_conductor.dependencies import clear_dependencies

        clear_dependencies()
        _assert_no_framework_imported()
        assert Network(name="n", framework="pypsa").has_registered_framework is True
        """
    )
