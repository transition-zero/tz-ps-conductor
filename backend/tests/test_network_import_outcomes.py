from __future__ import annotations

import json
import logging
import threading
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Protocol

import numpy as np
import pandas as pd
import pypsa
import pytest
import tz_ps_solver_pypsa  # noqa: F401  (registers the framework)
from pydantic import BaseModel
from tz_ps_datawarehouse import NetworkNotFoundError
from tz_ps_models import (
    ImportFailureReason,
    ImportOutcome,
    ImportRequest,
    Inconsistency,
    InvalidDimensionsError,
    InvalidNetworkFileError,
    InvalidNetworkValuesError,
    LocatedMessage,
    NetworkFileWarning,
    NetworkKey,
)
from tz_ps_models.dimensions import DimensionProblem
from tz_ps_models.parameter import ReferenceStrength
from tz_ps_models.references import UnresolvedReference
from tz_ps_ports import LoadFailureReason, NetworkLoadError

import tz_ps_conductor.network as network_module
import tz_ps_conductor.network_imports as network_imports_module
from tests.steps.network_file_uploads import read_upload
from tests.support.job_submitters import RecordingJobSubmitter
from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_import_staging_space,
    get_network_file_formats,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.dimension_limits import DimensionLimits
from tz_ps_conductor.import_staging import ImportStagingSpace
from tz_ps_conductor.logging_config import add_log_handler
from tz_ps_conductor.network_file_formats import get_importable_format
from tz_ps_conductor.network_imports import MAX_KEPT_WARNINGS, NetworkImports

_logger = logging.getLogger("tz_ps_pypsa.fake_reader")


def _log_located_warning(message: str) -> None:
    _logger.warning(message, extra=NetworkFileWarning.build_log_extra("Carrier", attribute="co2"))


class _Project:
    def __init__(self, save_network: Callable[[], object] | None = None) -> None:
        self._save_network = save_network

    def add_imported_network(self, *_: Any, **__: Any) -> Any:
        if self._save_network is not None:
            self._save_network()
        return SimpleNamespace(version_id="v1")


class BuildImports(Protocol):
    def __call__(
        self, read_file: Callable[[], object], save_network: Callable[[], object] | None = None
    ) -> NetworkImports: ...


@pytest.fixture
def build_imports(monkeypatch: pytest.MonkeyPatch) -> BuildImports:
    def build(
        read_file: Callable[[], object], save_network: Callable[[], object] | None = None
    ) -> NetworkImports:
        def load_uploaded_network_file(*_: Any, **__: Any) -> object:
            read_file()
            return SimpleNamespace()

        monkeypatch.setattr(
            network_imports_module,
            "Network",
            SimpleNamespace(load_uploaded_network_file=load_uploaded_network_file),
        )
        request = ImportRequest(
            project="acme",
            name="iberia",
            framework="PyPSA",
            format="pypsa-netcdf",
            file_name="iberia.nc",
            staged_file="0123.nc",
        )
        store = SimpleNamespace(get=lambda _: SimpleNamespace(request=request))
        # A staged path of one character would make the detail's path replacement rewrite
        # every other use of that character.
        staging = SimpleNamespace(build_path=lambda _: Path("/staged/0123.nc"))
        projects = SimpleNamespace(get=lambda _: _Project(save_network))
        return NetworkImports(
            projects=projects,  # type: ignore[arg-type]
            store=store,
            staging=staging,  # type: ignore[arg-type]
            executor=SimpleNamespace(),
            jobs=RecordingJobSubmitter(),
        )

    return build


def _import(imports: NetworkImports, import_id: str) -> ImportOutcome:
    return imports.read_staged_file(import_id) or imports.save_read_network(import_id)


def test_a_failed_import_keeps_the_warnings_logged_before_it_failed(
    build_imports: BuildImports,
) -> None:
    # Arrange
    def read_then_fail() -> None:
        _log_located_warning("dropped co2")
        raise ValueError("bad values")

    imports = build_imports(read_then_fail)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.failure_reason is ImportFailureReason.NETWORK_FILE_UNREADABLE
    assert [(w.location, w.message) for w in outcome.warnings] == [("Carrier..co2", "dropped co2")]


def test_an_import_logging_more_warnings_than_the_cap_keeps_the_first_and_counts_the_rest(
    caplog: pytest.LogCaptureFixture, build_imports: BuildImports
) -> None:
    # Arrange
    extra = 3

    def read_noisily() -> None:
        for index in range(MAX_KEPT_WARNINGS + extra):
            _log_located_warning(f"dropped {index}")

    imports = build_imports(read_noisily)

    # Act
    with caplog.at_level(logging.WARNING, logger=_logger.name):
        outcome = _import(imports, "import-1")

    # Assert
    assert [w.message for w in outcome.warnings] == [
        f"dropped {index}" for index in range(MAX_KEPT_WARNINGS)
    ]
    assert outcome.dropped_warnings == extra
    assert len(caplog.records) == MAX_KEPT_WARNINGS + extra


def test_an_import_logging_exactly_the_cap_drops_nothing(build_imports: BuildImports) -> None:
    # Arrange
    def read_noisily() -> None:
        for index in range(MAX_KEPT_WARNINGS):
            _log_located_warning(f"dropped {index}")

    imports = build_imports(read_noisily)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert len(outcome.warnings) == MAX_KEPT_WARNINGS
    assert outcome.dropped_warnings == 0


def test_a_failed_import_counts_the_warnings_it_did_not_keep(build_imports: BuildImports) -> None:
    # Arrange
    def read_noisily_then_fail() -> None:
        for index in range(MAX_KEPT_WARNINGS + 2):
            _log_located_warning(f"dropped {index}")
        raise ValueError("bad values")

    imports = build_imports(read_noisily_then_fail)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.failure_reason is ImportFailureReason.NETWORK_FILE_UNREADABLE
    assert (len(outcome.warnings), outcome.dropped_warnings) == (MAX_KEPT_WARNINGS, 2)


def test_a_warning_logged_on_another_thread_is_not_captured(build_imports: BuildImports) -> None:
    # Arrange
    def read_while_another_thread_warns() -> None:
        other = threading.Thread(target=_log_located_warning, args=("not ours",))
        other.start()
        other.join()
        _log_located_warning("ours")

    imports = build_imports(read_while_another_thread_warns)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert [w.message for w in outcome.warnings] == ["ours"]


class _EndsAnotherImportOnEmit(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        self.registration = add_log_handler(self)

    def emit(self, record: logging.LogRecord) -> None:
        self.registration.__exit__(None, None, None)


def test_a_warning_survives_another_imports_handler_being_removed_while_it_is_handled(
    build_imports: BuildImports,
) -> None:
    # Arrange
    other_import = _EndsAnotherImportOnEmit()
    other_import.registration.__enter__()
    imports = build_imports(lambda: _log_located_warning("ours"))

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert [w.message for w in outcome.warnings] == ["ours"]


def _use_config(monkeypatch: pytest.MonkeyPatch, root: Path, logging_levels: str) -> Path:
    # The import job opens the warehouse, which applies the document's logging section, so
    # the levels under test go in the document rather than through caplog.
    log_file = root / "conductor.log"
    sections = {
        "storage": {"root_path": str(root)},
        "logging": {
            "console_level": logging_levels,
            "file": {"path": str(log_file), "level": logging_levels},
        },
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(sections))
    clear_dependencies()
    return log_file


def _read_network_lines(log_file: Path) -> list[str]:
    prefix = " INFO tz_ps_conductor.network "
    lines = log_file.read_text(encoding="utf-8").splitlines() if log_file.exists() else []
    return [line.partition(prefix)[2] for line in lines if prefix in line]


class _Requests:
    def __init__(self) -> None:
        self._by_id: dict[str, ImportRequest] = {}

    def get(self, import_id: str) -> Any:
        return SimpleNamespace(request=self._by_id[import_id])

    def stage(
        self, staging: ImportStagingSpace, import_id: str, file_name: str, network: str
    ) -> str:
        staged_file = staging.write_staged_file(
            [read_upload(file_name)], max_bytes=10**9, file_extension=".nc"
        )
        self._by_id[import_id] = ImportRequest(
            project="acme",
            name=network,
            framework="PyPSA",
            format="pypsa-netcdf",
            file_name=file_name,
            staged_file=staged_file,
        )
        return staged_file


def _build_real_imports(requests: _Requests) -> tuple[NetworkImports, ImportStagingSpace]:
    Project.create("acme")
    staging = get_import_staging_space()
    imports = NetworkImports(
        projects=Project.build_default_factory(),
        store=requests,  # type: ignore[arg-type]
        staging=staging,
        executor=SimpleNamespace(),
        jobs=RecordingJobSubmitter(),
    )
    return imports, staging


def test_an_import_jobs_line_shows_the_uploaded_name_not_the_staged_one(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    log_file = _use_config(monkeypatch, tmp_path, "INFO")
    requests = _Requests()
    imports, staging = _build_real_imports(requests)
    staged_file = requests.stage(staging, "import-1", "example_3.nc", "iberia")

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.failure_reason is None
    [line] = _read_network_lines(log_file)
    assert line.startswith("network file 'example_3.nc' read")
    assert staged_file not in line


def test_warnings_are_collected_when_logging_was_never_configured(
    tmp_path: Path, build_imports: BuildImports
) -> None:
    # Arrange
    path = tmp_path / "unnamed-row.nc"
    path.write_bytes(read_upload("unnamed-row.nc"))
    imports = build_imports(lambda: Network.load_network_file("pypsa", path))

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert [warning.location for warning in outcome.warnings] == ["Carrier"]


@pytest.mark.parametrize("level", ["WARNING", "ERROR"])
def test_warnings_are_collected_when_every_handler_is_at(
    level: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _use_config(monkeypatch, tmp_path, level)
    requests = _Requests()
    imports, staging = _build_real_imports(requests)
    requests.stage(staging, "import-1", "unnamed-row.nc", "iberia")

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert [warning.location for warning in outcome.warnings] == ["Carrier"]


def test_each_warning_is_collected_once_and_the_line_agrees(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    log_file = _use_config(monkeypatch, tmp_path, "INFO")
    requests = _Requests()
    imports, staging = _build_real_imports(requests)
    requests.stage(staging, "import-1", "text-in-a-series.nc", "iberia")

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert [warning.location for warning in outcome.warnings] == ["Generator.g0.p_max_pu"]
    [line] = _read_network_lines(log_file)
    assert line.endswith(", 1 warnings, 1 of them about refused values")


def test_two_concurrent_imports_collect_only_their_own_warnings(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    log_file = _use_config(monkeypatch, tmp_path, "INFO")
    requests = _Requests()
    imports, staging = _build_real_imports(requests)
    requests.stage(staging, "import-row", "unnamed-row.nc", "row")
    requests.stage(staging, "import-series", "text-in-a-series.nc", "series")
    # Both reads wait here, so both imports' handlers are attached while either reader warns.
    both_reading = threading.Barrier(2, timeout=30)
    reader = get_importable_format(get_network_file_formats(), "pypsa-netcdf")

    class _ReadOnceBothAreReading:
        framework = reader.framework

        def read(self, path: Path) -> Any:
            read = reader.read(path)
            both_reading.wait()
            return read

    monkeypatch.setattr(
        network_module, "get_importable_format", lambda *_: _ReadOnceBothAreReading()
    )
    outcomes: dict[str, ImportOutcome] = {}

    def run(import_id: str) -> None:
        outcomes[import_id] = _import(imports, import_id)

    threads = [threading.Thread(target=run, args=(i,)) for i in ("import-row", "import-series")]

    # Act
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    # Assert
    assert [w.location for w in outcomes["import-row"].warnings] == ["Carrier"]
    assert [w.location for w in outcomes["import-series"].warnings] == ["Generator.g0.p_max_pu"]
    assert sorted(_read_network_lines(log_file)) == [
        "network file 'text-in-a-series.nc' read and translated by framework 'pypsa' into "
        "network 'series': 3 components, 3 timesteps, 1 series, 1 warnings, "
        "1 of them about refused values",
        "network file 'unnamed-row.nc' read and translated by framework 'pypsa' into "
        "network 'row': 2 components, 1 timesteps, 0 series, 1 warnings, "
        "0 of them about refused values",
    ]


def test_a_read_whose_save_then_fails_still_logs_the_line(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    log_file = _use_config(monkeypatch, tmp_path, "INFO")
    requests = _Requests()
    imports, staging = _build_real_imports(requests)
    requests.stage(staging, "import-1", "example_3.nc", "iberia")
    requests.stage(staging, "import-2", "example_3.nc", "iberia")
    _import(imports, "import-1")

    # Act
    outcome = _import(imports, "import-2")

    # Assert
    assert outcome.failure_reason is ImportFailureReason.NETWORK_EXISTS
    assert len(_read_network_lines(log_file)) == 2


def _write_periods_over_one_level_of_snapshots(path: Path) -> Path:
    # PyPSA never writes this file: it reads investment periods only over snapshots of
    # two levels, which the import refuses. A file edited by hand can hold them over one.
    network = pypsa.Network()
    network.set_snapshots(list(pd.date_range("2030-01-01", periods=3, freq="3h")))
    network.add("Bus", "b1")
    dataset = network.export_to_netcdf().assign_coords(investment_periods=[2030, 2040])
    dataset["investment_periods_objective"] = ("investment_periods", np.array([1.0, 0.5]))
    dataset.to_netcdf(path)
    return path


def test_an_imported_file_whose_investment_periods_are_weighted_warns_they_are_left_out(
    tmp_path: Path, build_imports: BuildImports
) -> None:
    # Arrange
    path = _write_periods_over_one_level_of_snapshots(tmp_path / "periods.nc")
    imports = build_imports(lambda: Network.load_network_file("pypsa", path))

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.failure_reason is None
    [warning] = [w for w in outcome.warnings if w.location == "investment_periods_objective"]
    assert "1.0 on 1 period, 0.5 on 1 period" in warning.message


def _read_a_valid_file() -> None:
    return None


def _refuse_two_inconsistent_values() -> None:
    # The save check is the one step that raises this error now: the translate step
    # raises InvalidNetworkFileError, which carries its own slug for each problem.
    raise InvalidNetworkValuesError(
        [
            Inconsistency("Link", "l0", "bus0", "5 is not valid, and the Link needs one"),
            Inconsistency("Link", "l0", "bus1", "6 is not valid, and the Link needs one"),
        ]
    )


def test_each_value_the_save_check_refuses_becomes_one_problem(
    build_imports: BuildImports,
) -> None:
    # Arrange
    imports = build_imports(_read_a_valid_file, _refuse_two_inconsistent_values)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.failure_reason is ImportFailureReason.INVALID_NETWORK_VALUES
    assert [
        (problem.type, problem.component_type, problem.name, problem.attribute)
        for problem in outcome.problems
    ] == [
        ("value-inconsistent", "Link", "l0", "bus0"),
        ("value-inconsistent", "Link", "l0", "bus1"),
    ]


def test_a_refused_value_s_problem_says_what_to_do_next(build_imports: BuildImports) -> None:
    # Arrange
    imports = build_imports(_read_a_valid_file, _refuse_two_inconsistent_values)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert [problem.message for problem in outcome.problems] == [
        "5 is not valid, and the Link needs one. Correct the value in the file, then "
        "import it again.",
        "6 is not valid, and the Link needs one. Correct the value in the file, then "
        "import it again.",
    ]


def test_a_refused_required_value_keeps_the_slug_the_translate_step_gave_it(
    build_imports: BuildImports,
) -> None:
    # Arrange
    problem = LocatedMessage(
        type="value-required",
        component_type="Link",
        name="l0",
        attribute="bus0",
        message="The value 5 is not valid, and the component cannot be built without it.",
    )

    def refuse() -> None:
        raise InvalidNetworkFileError([problem])

    imports = build_imports(refuse)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.failure_reason is ImportFailureReason.INVALID_NETWORK_VALUES
    assert outcome.problems == (problem,)


def test_a_problem_whose_reason_ends_in_a_full_stop_does_not_gain_a_second(
    build_imports: BuildImports,
) -> None:
    # Arrange
    def refuse() -> None:
        raise InvalidNetworkValuesError(
            [Inconsistency("Bus", "b0", "v_nom", "'x' holds the NUL character.")]
        )

    imports = build_imports(refuse)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert [problem.message for problem in outcome.problems] == [
        "'x' holds the NUL character. Correct the value in the file, then import it again."
    ]


def test_an_unresolved_reference_becomes_a_problem_of_its_own_type(
    build_imports: BuildImports,
) -> None:
    # Arrange
    reference = UnresolvedReference(
        "Generator", "wind", "bus", "ghost", ("Bus",), ReferenceStrength.REQUIRED
    )

    def refuse() -> None:
        raise InvalidNetworkValuesError([reference])

    imports = build_imports(refuse)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert [(problem.type, problem.attribute) for problem in outcome.problems] == [
        ("reference-unresolved", "bus")
    ]
    assert [problem.message for problem in outcome.problems] == [
        "Names Bus 'ghost', which the network does not hold. Add the component it names "
        "to the file, or point the value at one the file holds. Then import it again."
    ]


def test_a_refused_file_keeps_each_problem_s_own_type(build_imports: BuildImports) -> None:
    # Arrange
    problems = (
        LocatedMessage(
            type="series-misaligned",
            component_type="Generator",
            name="g0",
            attribute="p_max_pu",
            message="holds 2 values, but the file has 3 timesteps; give it 3.",
        ),
        LocatedMessage(type="more-problems", message="and 3 more problems"),
    )

    def refuse() -> None:
        raise InvalidNetworkFileError(problems)

    imports = build_imports(refuse)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.failure_reason is ImportFailureReason.INVALID_NETWORK_VALUES
    assert outcome.problems == problems


def test_a_pydantic_refusal_is_recorded_without_its_url_or_its_input(
    build_imports: BuildImports,
) -> None:
    # Arrange
    class _Row(BaseModel):
        count: int

    def refuse() -> None:
        _Row(count="lots")  # type: ignore[arg-type]

    imports = build_imports(refuse)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.detail is not None
    assert outcome.detail.startswith("count: Input should be a valid integer")
    assert "errors.pydantic.dev" not in outcome.detail
    assert "lots" not in outcome.detail
    assert outcome.problems == ()


_DIAGNOSIS_BY_LOAD_FAILURE = {
    LoadFailureReason.FILE_NOT_FOUND: "The server no longer has the file that you uploaded.",
    LoadFailureReason.PERMISSION_DENIED: (
        "The server has the file that you uploaded, but it cannot open it."
    ),
    LoadFailureReason.NOT_A_FILE: "The upload did not reach the server as one file.",
    LoadFailureReason.UNREADABLE_CONTENT: (
        "The server could not read this file as a file in this format."
    ),
    LoadFailureReason.LOAD_FAILED: (
        "The server read the file, but it found no network of this format in it."
    ),
}

_REMEDY_BY_LOAD_FAILURE = {
    LoadFailureReason.FILE_NOT_FOUND: "Upload the file again.",
    LoadFailureReason.PERMISSION_DENIED: (
        "Upload the file again. If the next import also fails, tell your administrator."
    ),
    LoadFailureReason.NOT_A_FILE: (
        "Upload one network file. Do not upload a folder or a web address."
    ),
    LoadFailureReason.UNREADABLE_CONTENT: (
        "Check that the file is complete and that you chose the correct format. "
        "Then upload the file again."
    ),
    LoadFailureReason.LOAD_FAILED: (
        "Choose the format that matches the file, or upload a file that holds a network."
    ),
}


def _build_expected_text(reason: LoadFailureReason) -> str:
    return f"{_DIAGNOSIS_BY_LOAD_FAILURE[reason]} {_REMEDY_BY_LOAD_FAILURE[reason]}"


def test_every_load_failure_reason_has_a_diagnosis_and_a_remedy_of_its_own() -> None:
    for words in (_DIAGNOSIS_BY_LOAD_FAILURE, _REMEDY_BY_LOAD_FAILURE):
        assert set(words) == set(LoadFailureReason)
        assert len(set(words.values())) == len(LoadFailureReason)


@pytest.mark.parametrize("reason", list(LoadFailureReason))
def test_a_file_the_reader_cannot_open_is_recorded_with_its_own_remedy_and_no_problems(
    build_imports: BuildImports, reason: LoadFailureReason
) -> None:
    # Arrange
    def refuse() -> None:
        raise NetworkLoadError(reason)

    imports = build_imports(refuse)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert (outcome.load_failure_reason, outcome.problems) == (reason.value, ())
    assert outcome.detail == _build_expected_text(reason)


@pytest.mark.parametrize("reason", list(LoadFailureReason))
def test_a_load_failure_is_recorded_with_no_reason_slug_in_the_words_the_user_reads(
    build_imports: BuildImports, reason: LoadFailureReason
) -> None:
    # Arrange
    def refuse() -> None:
        raise NetworkLoadError(reason)

    imports = build_imports(refuse)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.detail is not None
    assert [slug for slug in LoadFailureReason if slug.value in outcome.detail] == []


def test_a_load_failure_keeps_the_words_of_the_reader_after_the_diagnosis(
    build_imports: BuildImports,
) -> None:
    # Arrange
    said = "did not find a match in any of xarray's installed IO backends"

    def refuse() -> None:
        raise NetworkLoadError(LoadFailureReason.UNREADABLE_CONTENT, said)

    imports = build_imports(refuse)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    reason = LoadFailureReason.UNREADABLE_CONTENT
    assert outcome.detail == (
        f"{_DIAGNOSIS_BY_LOAD_FAILURE[reason]} {said[0].upper()}{said[1:]}. "
        f"{_REMEDY_BY_LOAD_FAILURE[reason]}"
    )


def test_a_load_failure_leaves_out_a_one_word_detail_a_caller_branches_on(
    build_imports: BuildImports,
) -> None:
    # Arrange
    def refuse() -> None:
        raise NetworkLoadError(LoadFailureReason.LOAD_FAILED, "not_pypsa")

    imports = build_imports(refuse)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.detail == _build_expected_text(LoadFailureReason.LOAD_FAILED)


def _refuse_the_labels() -> None:
    raise InvalidDimensionsError(
        [DimensionProblem("scenario.labels", "the dimension has 3 labels, and a save takes 2")]
    )


def test_a_replayed_save_over_a_lowered_label_limit_finds_the_network_it_saved(
    build_imports: BuildImports, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    saved = SimpleNamespace(authoring_import_id="import-1", version_id="v7")
    monkeypatch.setattr(_Project, "list_versions", lambda *_: [saved], raising=False)
    imports = build_imports(lambda: None, _refuse_the_labels)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.failure_reason is None, outcome
    assert outcome.version_id == "v7"


def test_a_label_limit_refusal_stands_where_another_import_saved_the_network(
    build_imports: BuildImports, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    saved = SimpleNamespace(authoring_import_id="import-0", version_id="v7")
    monkeypatch.setattr(_Project, "list_versions", lambda *_: [saved], raising=False)
    imports = build_imports(lambda: None, _refuse_the_labels)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.failure_reason is ImportFailureReason.INVALID_NETWORK_VALUES


def test_a_label_limit_refusal_stands_where_no_network_is_saved(
    build_imports: BuildImports, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    def find_no_network(*_: object) -> object:
        raise NetworkNotFoundError(NetworkKey(project="acme", name="iberia"))

    monkeypatch.setattr(_Project, "list_versions", find_no_network, raising=False)
    imports = build_imports(lambda: None, _refuse_the_labels)

    # Act
    outcome = _import(imports, "import-1")

    # Assert
    assert outcome.failure_reason is ImportFailureReason.INVALID_NETWORK_VALUES
    assert ["3 labels" in problem.message for problem in outcome.problems] == [True]


def test_a_replayed_save_of_a_stochastic_file_finds_its_network_under_a_lowered_limit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(tmp_path / "root")}}))
    clear_dependencies()
    path = tmp_path / "stochastic.nc"
    path.write_bytes(read_upload("stochastic.nc"))
    request = ImportRequest(
        project="acme",
        name="valley",
        framework="PyPSA",
        format="pypsa-netcdf",
        file_name="stochastic.nc",
        staged_file="0123.nc",
    )

    def build(max_labels: int) -> NetworkImports:
        return NetworkImports(
            projects=Project.build_factory(
                get_warehouse(),
                get_series_staging_space(),
                dimension_limits=DimensionLimits(max_labels),
            ),
            store=SimpleNamespace(get=lambda _: SimpleNamespace(request=request)),
            staging=SimpleNamespace(build_path=lambda _: path),  # type: ignore[arg-type]
            executor=SimpleNamespace(),
            jobs=RecordingJobSubmitter(),
        )

    Project.build_factory(get_warehouse(), get_series_staging_space()).create("acme")
    saved = build(2).save_read_network("import-1")

    # Act
    replayed = build(1).save_read_network("import-1")
    other = build(1).save_read_network("import-2")

    # Assert
    assert saved.version_id is not None, saved
    assert replayed.version_id == saved.version_id, replayed
    assert other.failure_reason is ImportFailureReason.INVALID_NETWORK_VALUES
    clear_dependencies()
