"""The pinned import fixture is described by a manifest rather than trusted.

These cover the machinery: fetching verifies bytes against a recorded checksum,
the recorded dimensions are checked against the file rather than assumed, and a
run that has not opted in skips the tests that need the fixture.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pypsa
import pytest

from tests.pinned_fixture import (
    MANIFEST,
    OPT_IN_ENV,
    FixtureChecksumError,
    FixtureDimensionError,
    Manifest,
    dimensions_of,
    opted_in,
    pinned_fixture_path,
    requires_pinned_fixture,
    verified,
)


def _write_fixture(path: Path, bus_count: int = 2) -> Path:
    network = pypsa.Network(name="stand-in")
    for index in range(bus_count):
        network.add("Bus", f"b{index}")
    network.add("Generator", "g0", bus="b0")
    network.export_to_netcdf(str(path))
    return path


def _manifest_for(path: Path, **overrides: object) -> Manifest:
    measured = dimensions_of(path)
    body: dict[str, object] = {
        "source_url": "https://example.invalid/pinned.nc",
        "version": "v1.2.3",
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "licence": "MIT",
        "cache_path": str(path.parent),
        "multi_period": False,
        "dimensions": {
            "buses": measured.buses,
            "snapshots": measured.snapshots,
            "rows_by_component": measured.rows_by_component,
            "size_on_disk": measured.size_on_disk,
        },
    }
    body.update(overrides)
    return Manifest.from_mapping(body)


class TestChecksum:
    def test_a_file_matching_the_recorded_checksum_is_accepted(self, tmp_path: Path) -> None:
        path = _write_fixture(tmp_path / "pinned.nc")

        assert verified(path, _manifest_for(path)) == path

    def test_a_checksum_mismatch_fails_and_names_the_mismatch(self, tmp_path: Path) -> None:
        path = _write_fixture(tmp_path / "pinned.nc")
        manifest = _manifest_for(path, sha256="0" * 64)

        with pytest.raises(FixtureChecksumError) as raised:
            verified(path, manifest)

        message = str(raised.value)
        assert "0" * 64 in message
        assert hashlib.sha256(path.read_bytes()).hexdigest() in message

    def test_a_missing_file_is_not_reported_as_a_checksum_mismatch(self, tmp_path: Path) -> None:
        # A fetch that produced nothing and a fetch that produced the wrong bytes need
        # different fixes, so they must not arrive as the same error.
        path = _write_fixture(tmp_path / "pinned.nc")
        manifest = _manifest_for(path)
        path.unlink()

        with pytest.raises(FileNotFoundError):
            verified(path, manifest)


class TestDimensions:
    def test_the_recorded_dimensions_match_the_file(self, tmp_path: Path) -> None:
        path = _write_fixture(tmp_path / "pinned.nc", bus_count=3)
        manifest = _manifest_for(path)

        assert manifest.dimensions == dimensions_of(path)

    def test_a_bus_count_that_drifts_names_the_dimension_and_both_values(
        self, tmp_path: Path
    ) -> None:
        path = _write_fixture(tmp_path / "pinned.nc", bus_count=2)
        manifest = _manifest_for(path)
        drifted = manifest.with_dimension("buses", 99)

        with pytest.raises(FixtureDimensionError) as raised:
            drifted.check_against(path)

        message = str(raised.value)
        assert "buses" in message
        assert "99" in message
        assert "2" in message

    def test_a_size_on_disk_that_drifts_is_reported(self, tmp_path: Path) -> None:
        path = _write_fixture(tmp_path / "pinned.nc")
        drifted = _manifest_for(path).with_dimension("size_on_disk", 1)

        with pytest.raises(FixtureDimensionError) as raised:
            drifted.check_against(path)

        assert "size_on_disk" in str(raised.value)


class TestSnapshotIndex:
    def test_a_flat_snapshot_index_is_accepted(self, tmp_path: Path) -> None:
        path = _write_fixture(tmp_path / "pinned.nc")

        assert pypsa.Network(str(path)).snapshots.nlevels == 1

    def test_the_manifest_records_that_the_source_is_not_multi_period(self, tmp_path: Path) -> None:
        # Structured (MultiIndex) snapshots are refused outright, so a multi-period source
        # would make every scale scenario unrunnable. It is a selection requirement,
        # not something the fidelity work is meant to discover.
        path = _write_fixture(tmp_path / "pinned.nc")

        assert _manifest_for(path).multi_period is False

    def test_a_manifest_declaring_multi_period_is_refused(self, tmp_path: Path) -> None:
        path = _write_fixture(tmp_path / "pinned.nc")

        with pytest.raises(ValueError, match="multi-period"):
            _manifest_for(path, multi_period=True)


class TestOptIn:
    def test_a_run_without_the_opt_in_is_not_opted_in(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.delenv(OPT_IN_ENV, raising=False)

        assert opted_in() is False

    def test_setting_the_variable_opts_in(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv(OPT_IN_ENV, "1")

        assert opted_in() is True

    def test_an_empty_value_does_not_opt_in(self, monkeypatch: pytest.MonkeyPatch) -> None:
        # An unset variable and one exported empty by a CI template mean the same thing.
        monkeypatch.setenv(OPT_IN_ENV, "")

        assert opted_in() is False


class TestManifestFile:
    def test_a_manifest_round_trips_through_json(self, tmp_path: Path) -> None:
        path = _write_fixture(tmp_path / "pinned.nc")
        manifest = _manifest_for(path)
        written = tmp_path / "manifest.json"
        written.write_text(json.dumps(manifest.as_mapping()), encoding="utf-8")

        assert Manifest.from_json(written) == manifest

    def test_a_manifest_missing_a_required_field_is_refused(self, tmp_path: Path) -> None:
        path = _write_fixture(tmp_path / "pinned.nc")
        body = _manifest_for(path).as_mapping()
        del body["licence"]
        written = tmp_path / "manifest.json"
        written.write_text(json.dumps(body), encoding="utf-8")

        with pytest.raises(ValueError, match="licence"):
            Manifest.from_json(written)


def test_pypsas_bundled_type_tables_are_not_recorded_as_dimensions(tmp_path: Path) -> None:
    # line_types and transformer_types ship with PyPSA and are populated in an empty
    # network, so recording the bundled ones would make a PyPSA bump look like drift.
    path = _write_fixture(tmp_path / "pinned.nc")

    recorded = dimensions_of(path).rows_by_component

    assert "line_types" not in recorded
    assert "transformer_types" not in recorded
    assert recorded["buses"] == 2


def test_a_type_the_model_defines_itself_is_recorded(tmp_path: Path) -> None:
    # Only the types PyPSA bundles are skipped. One the model adds is its own content,
    # and losing it would hide exactly the drift these dimensions exist to catch.
    network = pypsa.Network(name="custom-types")
    network.add("Bus", "b0")
    network.add(
        "LineType",
        "custom-400kv",
        r_per_length=0.02,
        x_per_length=0.3,
        c_per_length=12.0,
        i_nom=1.3,
    )
    path = tmp_path / "custom.nc"
    network.export_to_netcdf(str(path))

    recorded = dimensions_of(path).rows_by_component

    assert recorded["line_types"] == 1
    assert "transformer_types" not in recorded


class TestThePinnedFixture:
    """Against the real file. Skipped unless the run opted in."""

    def test_the_committed_manifest_parses(self) -> None:
        assert MANIFEST.sha256

    @requires_pinned_fixture
    def test_the_file_matches_the_recorded_checksum(self) -> None:
        assert verified(pinned_fixture_path(), MANIFEST).is_file()

    @requires_pinned_fixture
    def test_the_recorded_dimensions_match_the_file(self) -> None:
        MANIFEST.check_against(pinned_fixture_path())

    @requires_pinned_fixture
    def test_its_snapshots_are_a_flat_index(self) -> None:
        # A MultiIndex would make every scale scenario unrunnable, so this is checked
        # against the file rather than left to the manifest's own claim.
        assert pypsa.Network(str(pinned_fixture_path())).snapshots.nlevels == 1
