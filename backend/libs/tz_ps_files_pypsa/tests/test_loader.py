"""load_pypsa_network - a path becomes a loaded PyPSA network, or a typed refusal.

Every classification here was checked against what PyPSA 1.3.0 actually raises,
not assumed: a missing path and a path whose parent is a file both surface as
FileNotFoundError, bytes that are not NetCDF surface as a ValueError from
xarray's backend guessing, and a truncated file surfaces as an OSError from the
HDF layer.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

import pytest
from tz_ps_models import NetworkModel
from tz_ps_ports import LoadFailureReason, NetworkLoadError


def _pypsa_installed() -> bool:
    return importlib.util.find_spec("pypsa") is not None


requires_pypsa = pytest.mark.skipif(not _pypsa_installed(), reason="pypsa runtime required")


def _with_snapshots(network: Any, index: Any) -> Any:
    """Set a network's snapshots from a pandas index.

    The index is passed whole. PyPSA types the parameter `Sequence[Any]`, which a
    pandas Index is not, and `list(index)` is not a way round it: pandas cannot rebuild
    a MultiIndex's level names from tuples, so a multi-period index is lost.
    """
    network.set_snapshots(index)
    return network


pytestmark = requires_pypsa


@pytest.fixture()
def a_pypsa_file(tmp_path: Path) -> Path:
    import pypsa

    network = pypsa.Network()
    network.name = "small-net"
    network.add("Bus", "b1")
    network.add("Bus", "b2")
    network.add("Generator", "g1", bus="b1")
    path = tmp_path / "small.nc"
    network.export_to_netcdf(path)
    return path


def _without_the_pypsa_version(source: Path, destination: Path) -> Path:
    """A copy of a real PyPSA file with its version attribute removed.

    Stands in for a file written by a PyPSA old enough to predate the attribute -
    the population issue #94 is about.
    """
    import xarray as xr

    with xr.open_dataset(source) as dataset:
        stripped = dataset.load()
    stripped.attrs.pop("network_pypsa_version", None)
    stripped.to_netcdf(destination)
    return destination


def test_a_missing_path_is_file_not_found(tmp_path: Path) -> None:
    from tz_ps_files_pypsa.loader import load_pypsa_network

    with pytest.raises(NetworkLoadError) as caught:
        load_pypsa_network(tmp_path / "nope.nc")

    assert caught.value.reason is LoadFailureReason.FILE_NOT_FOUND
    assert isinstance(caught.value.__cause__, FileNotFoundError)


def test_a_path_whose_parent_is_a_file_is_file_not_found(tmp_path: Path) -> None:
    # The ordinary way into the unclassified branch, kept out of it deliberately:
    # the file genuinely does not exist, the path just fails to resolve.
    from tz_ps_files_pypsa.loader import load_pypsa_network

    not_a_directory = tmp_path / "plain.txt"
    not_a_directory.write_text("x")

    with pytest.raises(NetworkLoadError) as caught:
        load_pypsa_network(not_a_directory / "inner.nc")

    assert caught.value.reason is LoadFailureReason.FILE_NOT_FOUND


def test_a_directory_is_refused_without_being_opened(tmp_path: Path, monkeypatch: Any) -> None:
    from tz_ps_files_pypsa import loader
    from tz_ps_reader_support import _opening

    directory = tmp_path / "adir.nc"
    directory.mkdir()
    monkeypatch.setattr(_opening, "_open_xarray_dataset", _must_not_be_called)

    with pytest.raises(NetworkLoadError) as caught:
        loader.load_pypsa_network(directory)

    assert caught.value.reason is LoadFailureReason.NOT_A_FILE
    assert caught.value.__cause__ is None


def test_a_remote_url_is_refused_without_being_fetched(monkeypatch: Any) -> None:
    # The reader would fetch a URL handed to it, so the refusal has to happen before
    # the call rather than by classifying what comes back from it.
    from tz_ps_files_pypsa import loader
    from tz_ps_reader_support import _opening

    monkeypatch.setattr(_opening, "_open_xarray_dataset", _must_not_be_called)

    with pytest.raises(NetworkLoadError) as caught:
        loader.load_pypsa_network("https://example.invalid/network.nc")

    assert caught.value.reason is LoadFailureReason.NOT_A_FILE
    assert caught.value.__cause__ is None


def test_permission_denied_is_classified(a_pypsa_file: Path, monkeypatch: Any) -> None:
    # Raised at the reader boundary rather than by changing the file's mode:
    # containerised CI commonly runs as root, root ignores the read bit, and the
    # test would pass without reproducing the condition. What is under test is the
    # classification, not the operating system's enforcement.
    from tz_ps_files_pypsa import loader
    from tz_ps_reader_support import _opening

    monkeypatch.setattr(_opening, "_open_xarray_dataset", _raising(PermissionError(13, "denied")))

    with pytest.raises(NetworkLoadError) as caught:
        loader.load_pypsa_network(a_pypsa_file)

    assert caught.value.reason is LoadFailureReason.PERMISSION_DENIED
    assert isinstance(caught.value.__cause__, PermissionError)


def test_bytes_that_are_not_netcdf_are_unreadable_content(tmp_path: Path) -> None:
    from tz_ps_files_pypsa.loader import load_pypsa_network

    junk = tmp_path / "junk.nc"
    junk.write_bytes(b"not netcdf at all")

    with pytest.raises(NetworkLoadError) as caught:
        load_pypsa_network(junk)

    assert caught.value.reason is LoadFailureReason.UNREADABLE_CONTENT
    assert caught.value.__cause__ is not None


def test_a_zero_byte_file_is_unreadable_content(tmp_path: Path) -> None:
    from tz_ps_files_pypsa.loader import load_pypsa_network

    empty = tmp_path / "empty.nc"
    empty.write_bytes(b"")

    with pytest.raises(NetworkLoadError) as caught:
        load_pypsa_network(empty)

    assert caught.value.reason is LoadFailureReason.UNREADABLE_CONTENT


def test_an_unclassified_reader_failure_names_its_type(
    a_pypsa_file: Path, monkeypatch: Any
) -> None:
    # The catch-all means "the load call failed for a reason not otherwise
    # classified", so the detail carries the type name - the difference between a
    # debuggable unknown and an opaque one.
    from tz_ps_files_pypsa import loader
    from tz_ps_reader_support import _opening

    monkeypatch.setattr(_opening, "_open_xarray_dataset", _raising(RecursionError("too deep")))

    with pytest.raises(NetworkLoadError) as caught:
        loader.load_pypsa_network(a_pypsa_file)

    assert caught.value.reason is LoadFailureReason.LOAD_FAILED
    assert caught.value.detail == "RecursionError"
    assert isinstance(caught.value.__cause__, RecursionError)


def test_a_foreign_netcdf_is_refused_as_not_pypsa(tmp_path: Path) -> None:
    # A NetCDF this reader has never seen opens without complaint and yields
    # nothing, so a caller pointing at the wrong file would otherwise get an empty
    # model and no signal.
    import numpy as np
    import xarray as xr
    from tz_ps_files_pypsa.loader import load_pypsa_network

    foreign = tmp_path / "foreign.nc"
    xr.Dataset({"temperature": ("t", np.arange(5.0))}).to_netcdf(foreign)

    with pytest.raises(NetworkLoadError) as caught:
        load_pypsa_network(foreign)

    assert caught.value.reason is LoadFailureReason.LOAD_FAILED
    assert caught.value.detail == "not_pypsa"


def test_an_empty_but_genuine_pypsa_file_loads(tmp_path: Path) -> None:
    # A network with nothing in it is a legitimate PyPSA network, and it is
    # indistinguishable from a foreign file by content alone - the version
    # attribute is the only thing that separates them.
    import pypsa
    from tz_ps_files_pypsa.loader import load_pypsa_network

    path = tmp_path / "empty.nc"
    pypsa.Network().export_to_netcdf(path)

    loaded = load_pypsa_network(path)
    buses = next(group for group in loaded.components if group.name == "Bus")

    assert buses.empty


def test_a_file_with_no_version_attribute_but_real_content_loads(
    a_pypsa_file: Path, tmp_path: Path
) -> None:
    # The refusal is about a silently empty import, not about provenance. A file
    # with components in it causes no such harm whatever it claims, and refusing
    # it would answer issue #94's open question here rather than where it belongs.
    from tz_ps_files_pypsa.loader import load_pypsa_network

    stripped = _without_the_pypsa_version(a_pypsa_file, tmp_path / "stripped.nc")

    loaded = load_pypsa_network(stripped)
    buses = next(group for group in loaded.components if group.name == "Bus")

    assert len(buses.static) == 2


def _must_not_be_called(path: Path, group: str | None = None) -> Any:
    raise AssertionError(f"the reader was invoked for {path}")


def _raising(error: Exception) -> Any:
    def _raise(path: Path, group: str | None = None) -> Any:
        raise error

    return _raise


class TestAnythingTheReaderWouldFetch:
    """A path this test calls a URL would be fetched if it reached the reader, and this
    import path is not an outbound-network surface. Our list of schemes and its test each catch
    things the other misses, so both are asked.
    """

    @pytest.mark.parametrize(
        "url",
        [
            "https://example.com/n.nc",
            "sftp://example.com/n.nc",
            "ssh://example.com/n.nc",
            "s3://bucket.example.com/n.nc",
        ],
    )
    def test_it_is_refused_before_anything_is_opened(self, url: str) -> None:
        from tz_ps_files_pypsa.loader import load_pypsa_network

        with pytest.raises(NetworkLoadError) as raised:
            load_pypsa_network(url)

        assert raised.value.reason is LoadFailureReason.NOT_A_FILE

    def test_a_local_path_with_a_colon_is_still_not_a_url(self, tmp_path: Path) -> None:
        from tz_ps_files_pypsa.loader import load_pypsa_network

        with pytest.raises(NetworkLoadError) as raised:
            load_pypsa_network(str(tmp_path / "scenario:a.nc"))

        assert raised.value.reason is LoadFailureReason.FILE_NOT_FOUND


@requires_pypsa
def test_a_type_row_holding_only_defaults_survives_the_catalogue(tmp_path: Path) -> None:
    """A file names a type but writes no columns for it when every value is default.

    pandas calls a frame with rows and no columns empty, so testing the frame rather
    than its index reads that file as carrying no type rows at all and replaces it with
    the shipped catalogue. The row disappears and the line naming it is left pointing
    at a component the network does not hold.
    """
    import pypsa
    from tz_ps_files_pypsa.loader import load_pypsa_network

    network = pypsa.Network()
    network.add("Bus", ["a", "b"], v_nom=380.0)
    network.add("LineType", "house-special")
    network.add("Line", "ln", bus0="a", bus1="b", type="house-special", length=5.0)
    path = tmp_path / "defaulted_type.nc"
    network.export_to_netcdf(path)

    group = next(g for g in load_pypsa_network(path).components if g.name == "LineType")

    assert "house-special" in group.static.index


class TestTheReasonKeepsWhatWentWrong:
    """A reason a caller branches on, and a message a person can act on.

    Three of the four classified failures threw the message away, so a mistyped path
    reported `file_not_found` without naming the path, and a valid file the reader
    could not decode reported `unreadable_content` without saying what it could not decode.
    """

    @requires_pypsa
    def test_a_file_that_will_not_decode_says_what_would_not_decode(self, tmp_path: Path) -> None:
        import numpy as np
        import xarray as xr
        from tz_ps_files_pypsa.loader import load_pypsa_network

        # A structurally valid NetCDF whose time units xarray refuses: the file is fine,
        # the reader cannot read it, and only the message distinguishes the two.
        dataset = xr.Dataset({"t": ("t", np.arange(3.0))})
        dataset["t"].attrs = {"units": "days since 0000-01-01", "calendar": "gregorian"}
        path = tmp_path / "undecodable.nc"
        dataset.to_netcdf(path)

        with pytest.raises(NetworkLoadError) as raised:
            load_pypsa_network(path)

        assert raised.value.detail is not None
        assert "decode" in raised.value.detail


class TestAGroupTheRegistryDoesNotName:
    """A file may hold a component type the vendored registry has never heard of.

    Reading the file's own variables is what lets such a group be seen at all, so
    dropping it here would reproduce the loss this reader exists to remove. It is
    carried instead, and the framework importer stores it as a generic component with
    its values intact, which is what that importer already does for a registry gap.
    """

    @staticmethod
    def _with_an_unknown_group(tmp_path: Path) -> Path:
        import pypsa
        import xarray as xr

        network = pypsa.Network()
        network.add("Bus", "b1", v_nom=380.0)
        network.add("Generator", "g1", bus="b1", p_nom=100.0)
        written = tmp_path / "known.nc"
        network.export_to_netcdf(written)

        # What a component type a newer framework added looks like from here.
        dataset = xr.load_dataset(written)
        renamed = {
            str(v): str(v).replace("generators", "flywheels")
            for v in list(dataset.variables) + list(dataset.dims)
            if str(v).startswith("generators")
        }
        unknown = tmp_path / "unknown.nc"
        dataset.rename(renamed).to_netcdf(unknown)
        return unknown

    @requires_pypsa
    def test_the_group_is_carried_rather_than_dropped(self, tmp_path: Path) -> None:
        from tz_ps_files_pypsa.loader import load_pypsa_network

        network = load_pypsa_network(self._with_an_unknown_group(tmp_path))

        carried = {group.name for group in network.components if not group.empty}
        assert "flywheels" in carried

    @requires_pypsa
    def test_its_values_survive_the_import(self, tmp_path: Path) -> None:
        from tz_ps_files_pypsa.loader import load_pypsa_network
        from tz_ps_pypsa.statics import import_pypsa_network

        path = self._with_an_unknown_group(tmp_path)
        model = import_pypsa_network(load_pypsa_network(path))

        unknown = [c for c in model.components if c.component_type == "flywheels"]
        assert unknown, [c.component_type for c in model.components]
        assert unknown[0].unmapped.get("p_nom") == 100.0

    @requires_pypsa
    def test_a_series_frame_index_is_not_read_as_a_component_group(self, tmp_path: Path) -> None:
        # `generators_t_p_max_pu_i` ends the same way a component index does and is the
        # column index of a per-timestep frame, not a collection of components.
        import pypsa
        from tz_ps_files_pypsa.loader import load_pypsa_network

        network = pypsa.Network()
        _with_snapshots(network, range(3))
        network.add("Bus", "b1", v_nom=380.0)
        network.add("Generator", "g1", bus="b1", p_nom=100.0)
        network.generators_t.p_max_pu["g1"] = [0.1, 0.2, 0.3]
        path = tmp_path / "with_series.nc"
        network.export_to_netcdf(path)

        names = {group.name for group in load_pypsa_network(path).components}

        assert not [n for n in names if "_t_" in n]


class TestWhichTypeRowWinsANameClash:
    """The file's row wins over the shipped one, and nothing tested that it did.

    Reversing the rule left every test passing, because the framework's own exporter
    drops its whole standard-type catalogue on export: a row it ships cannot reach a
    file it wrote, so no fixture written by it can carry the clash. Only a hand-built
    dataset or another writer can, which is what this stands in for.
    """

    @requires_pypsa
    def test_the_edited_row_is_the_one_kept(self) -> None:
        import pandas as pd
        from tz_ps_files_pypsa._projection import _build_over_the_shipped_catalogue
        from tz_ps_pypsa.registry import build_standard_type_table

        shipped = build_standard_type_table("LineType")
        clashing = str(shipped.index[0])
        edited = pd.DataFrame({"r_per_length": [999.0]}, index=pd.Index([clashing]))

        combined = _build_over_the_shipped_catalogue("LineType", edited, _no_declared_defaults())

        assert combined.loc[clashing, "r_per_length"] == 999.0

    @requires_pypsa
    def test_the_rows_the_file_left_out_are_still_there(self) -> None:
        import pandas as pd
        from tz_ps_files_pypsa._projection import _build_over_the_shipped_catalogue
        from tz_ps_pypsa.registry import build_standard_type_table

        shipped = build_standard_type_table("LineType")
        edited = pd.DataFrame({"r_per_length": [999.0]}, index=pd.Index([str(shipped.index[0])]))

        combined = _build_over_the_shipped_catalogue("LineType", edited, _no_declared_defaults())

        assert set(shipped.index) <= set(combined.index)


def _no_declared_defaults() -> Any:
    import pandas as pd

    return pd.DataFrame(columns=["default", "status"])


@requires_pypsa
def test_the_timestep_label_names_are_the_ones_the_framework_uses() -> None:
    """The labels are matched by name, so the names are a copy of a framework fact.

    PyPSA names its snapshot index levels `snapshot` when flat, and `period` and
    `timestep` when multi-period. A version renaming one, or adding a third kind of
    level, would leave the reader finding no labels and falling back to positions,
    which is a whole network's time axis quietly replaced by row numbers.
    """
    import pandas as pd
    import pypsa
    from tz_ps_files_pypsa._projection import _SNAPSHOT_LABELS

    flat = pypsa.Network()
    _with_snapshots(flat, pd.date_range("2030-01-01", periods=2, freq="h"))
    multi_period = pypsa.Network()
    _with_snapshots(
        multi_period,
        pd.MultiIndex.from_product([[2030], pd.date_range("2030-01-01", periods=2)]),
    )

    used = set(flat.snapshots.names) | set(multi_period.snapshots.names)

    assert used == set(_SNAPSHOT_LABELS)


class TestWhichVariablesAreTheTimestepLabels:
    """The labels are recognised by name, not by not being something else.

    Finding them by removing the weighting columns makes every other variable on the
    snapshots dimension an index level, so a version that writes a weighting this code
    does not know about turns a flat index into a structured one. The models refuse a
    structured index, so the whole file is then refused for a reason that is not true
    of it. Older PyPSA wrote one `snapshots_weightings` where current PyPSA writes
    three separate columns, which is exactly the cross-version case this reader is for.
    """

    @staticmethod
    def _with_one_weightings_column(tmp_path: Path) -> Path:
        import numpy as np
        import pandas as pd
        import pypsa
        import xarray as xr

        network = pypsa.Network()
        _with_snapshots(network, pd.date_range("2030-01-01", periods=3, freq="h"))
        network.add("Bus", "b1", v_nom=380.0)
        written = tmp_path / "modern.nc"
        network.export_to_netcdf(written)

        dataset = xr.load_dataset(written)
        for column in ("snapshots_objective", "snapshots_stores", "snapshots_generators"):
            if column in dataset.variables:
                dataset = dataset.drop_vars(column)
        dataset["snapshots_weightings"] = ("snapshots", np.ones(dataset.sizes["snapshots"]))
        older = tmp_path / "older.nc"
        dataset.to_netcdf(older)
        return older

    @requires_pypsa
    def test_an_unknown_weighting_does_not_become_an_index_level(self, tmp_path: Path) -> None:
        from tz_ps_files_pypsa.loader import load_pypsa_network

        snapshots = load_pypsa_network(self._with_one_weightings_column(tmp_path)).snapshots

        assert getattr(snapshots, "nlevels", 1) == 1

    @requires_pypsa
    def test_the_timesteps_are_still_the_labels_the_file_holds(self, tmp_path: Path) -> None:
        from tz_ps_files_pypsa.loader import load_pypsa_network

        snapshots = load_pypsa_network(self._with_one_weightings_column(tmp_path)).snapshots

        assert snapshots is not None
        assert str(snapshots[0]).startswith("2030-01-01")


class TestIdentifiersWrittenAsCharacterArrays:
    """A NetCDF file may hold text as fixed-width characters rather than as strings.

    A writer that is not xarray does this routinely, and the values come back as bytes.
    The attribute values were already decoded; the names were not, so a bus called `bus`
    imported as `b'bus'` while a generator's `bus` attribute still said `bus`. The
    reference then pointed at a component the network did not hold, with nothing raised
    and nothing logged.
    """

    @staticmethod
    def _file_with_character_identifiers(tmp_path: Path) -> Path:
        import netCDF4
        import numpy as np

        def characters(names: list[str], width: int = 16) -> Any:
            block = np.zeros((len(names), width), dtype="S1")
            for row, name in enumerate(names):
                block[row, : len(name)] = [letter.encode() for letter in name]
            return block

        path = tmp_path / "character_arrays.nc"
        with netCDF4.Dataset(path, "w") as dataset:
            dataset.createDimension("nchar", 16)
            dataset.createDimension("buses_i", 1)
            dataset.createDimension("generators_i", 1)
            dataset.createVariable("buses_i", "S1", ("buses_i", "nchar"))[:] = characters(["bus"])
            dataset.createVariable("generators_i", "S1", ("generators_i", "nchar"))[:] = characters(
                ["gen"]
            )
            dataset.createVariable("generators_bus", "S1", ("generators_i", "nchar"))[:] = (
                characters(["bus"])
            )
            dataset.createVariable("generators_p_nom", "f8", ("generators_i",))[:] = [100.0]
            dataset.network_pypsa_version = "1.2.4"
            dataset.network_name = "character arrays"
        return path

    @requires_pypsa
    def test_a_name_is_the_text_not_its_repr(self, tmp_path: Path) -> None:
        from tz_ps_files_pypsa.loader import load_pypsa_network

        path = self._file_with_character_identifiers(tmp_path)

        names = {
            group.name: list(group.static.index)
            for group in load_pypsa_network(path).components
            if not group.static.index.empty
        }

        assert names["Bus"] == ["bus"], names
        assert names["Generator"] == ["gen"], names

    @requires_pypsa
    def test_a_reference_still_finds_the_component_it_names(self, tmp_path: Path) -> None:
        from tz_ps_files_pypsa.loader import load_pypsa_network
        from tz_ps_pypsa.statics import import_pypsa_network

        path = self._file_with_character_identifiers(tmp_path)
        model = import_pypsa_network(load_pypsa_network(path))

        buses = {component.name for component in model.list_components("Bus")}
        generator = model.list_components("Generator")[0]

        assert generator.metadata["bus"] in buses, (generator.metadata["bus"], buses)

    @requires_pypsa
    def test_it_reads_the_same_as_the_framework_does(self, tmp_path: Path) -> None:
        import pypsa
        from tz_ps_files_pypsa.loader import load_pypsa_network
        from tz_ps_pypsa.statics import import_pypsa_network

        path = self._file_with_character_identifiers(tmp_path)

        ours = import_pypsa_network(load_pypsa_network(path))
        theirs = import_pypsa_network(pypsa.Network(str(path)))

        assert {(c.component_type, c.name) for c in ours.components} == {
            (c.component_type, c.name) for c in theirs.components
        }


WRITTEN_BY_PYPSA_1_4_0 = Path(__file__).parent / "fixtures" / "written_by_pypsa_1_4_0.nc"


@requires_pypsa
def test_a_file_written_by_pypsa_1_4_0_imports_its_start_up_cost_series() -> None:
    import xarray as xr
    from tz_ps_files_pypsa.loader import load_pypsa_network
    from tz_ps_models import ComponentKey
    from tz_ps_pypsa.statics import import_pypsa_network

    with xr.open_dataset(WRITTEN_BY_PYPSA_1_4_0) as dataset:
        assert dataset.attrs["network_pypsa_version"] == "1.4.0"

    model = import_pypsa_network(load_pypsa_network(WRITTEN_BY_PYPSA_1_4_0))

    assert model.timesteps == ("t0", "t1", "t2")
    gas = ComponentKey(name="gas", component_type="Generator")
    start_up_cost = model.find_value(gas, "start_up_cost")
    assert start_up_cost is not None and not isinstance(start_up_cost, float)
    assert start_up_cost.tolist() == [100.0, 200.0, 400.0]


def test_an_objective_the_file_holds_at_another_width_is_still_read(
    a_pypsa_file: Path, tmp_path: Path
) -> None:
    """A NetCDF attribute comes back as a numpy scalar of whatever width the file holds,
    and only ``float64`` subclasses ``float``, so a narrower objective read as absent."""
    import numpy as np
    import xarray as xr
    from tz_ps_files_pypsa.loader import load_pypsa_network

    with xr.open_dataset(a_pypsa_file) as opened:
        held = opened.load()
    held.attrs["network__objective"] = np.float32(1250.5)
    held.attrs["network__objective_constant"] = np.int64(7)
    path = tmp_path / "narrow.nc"
    held.to_netcdf(path)

    read = load_pypsa_network(path)

    assert read.objective == pytest.approx(1250.5)
    assert read.objective_constant == 7.0


class TestAComponentWithMoreThanTwoPorts:
    def _file(self, tmp_path: Path) -> Path:
        import pypsa

        network = pypsa.Network()
        network.set_snapshots(["t0", "t1"])
        for bus in ("gas", "power", "heat", "co2"):
            network.add("Bus", bus)
        network.add("Link", "boiler", bus0="gas", bus1="heat")
        network.add(
            "Link", "chp", bus0="gas", bus1="power", bus2="heat", bus3="co2",
            efficiency=0.3, efficiency2=[0.3, 0.4], efficiency3=0.2,
        )  # fmt: skip
        network.add("Process", "burner", bus0="gas", bus1="heat")
        network.add("Process", "engine", bus0="gas", bus1="power", bus2="heat", rate2=[0.3, 0.4])
        path = tmp_path / "multi-port.nc"
        network.export_to_netcdf(path)
        return path

    def _read_both_ways(self, path: Path) -> tuple[NetworkModel, NetworkModel]:
        import pypsa
        from tz_ps_files_pypsa.loader import load_pypsa_network
        from tz_ps_pypsa.statics import import_pypsa_network

        return (
            import_pypsa_network(load_pypsa_network(path)),
            import_pypsa_network(pypsa.Network(str(path))),
        )

    def _dump_ported(self, model: NetworkModel) -> dict[tuple[str, str], str]:
        # `repr`, because an attribute nobody set can dump as NaN, which is not equal to itself.
        return {
            (each.component_type, each.name): repr(each.model_dump())
            for each in model.components
            if each.component_type in ("Link", "Process")
        }

    def test_no_port_is_left_in_unmapped(self, tmp_path: Path) -> None:
        ours, _ = self._read_both_ways(self._file(tmp_path))

        ported = {
            (each.component_type, each.name): each
            for each in ours.components
            if each.component_type in ("Link", "Process")
        }
        assert {key: each.unmapped for key, each in ported.items()} == dict.fromkeys(ported, {})
        ports = ported["Link", "chp"].model_dump()
        assert (ports["bus2"], ports["bus3"]) == ("heat", "co2")
        assert ported["Process", "engine"].model_dump()["bus2"] == "heat"

    def test_each_component_reads_the_same_as_the_framework_reads_it(self, tmp_path: Path) -> None:
        from tz_ps_models import ComponentKey

        ours, theirs = self._read_both_ways(self._file(tmp_path))

        assert len(self._dump_ported(ours)) == 4
        assert self._dump_ported(ours) == self._dump_ported(theirs)
        for component_type, name, attribute in (
            ("Link", "chp", "efficiency2"),
            ("Process", "engine", "rate2"),
        ):
            key = ComponentKey(name=name, component_type=component_type)
            for model in (ours, theirs):
                varying = model.find_value(key, attribute)
                assert varying is not None and not isinstance(varying, float)
                assert varying.tolist() == [0.3, 0.4]

    def test_a_port_with_no_bus_in_the_file_reads_as_the_framework_reads_it(
        self, tmp_path: Path
    ) -> None:
        import xarray as xr

        # PyPSA leaves out a column whose every value is the default, so a file can hold
        # `efficiency2` and no `bus2`.
        with xr.open_dataset(self._file(tmp_path)) as dataset:
            without_buses = dataset.drop_vars(["links_bus2", "links_bus3"]).load()
        path = tmp_path / "no-further-bus.nc"
        without_buses.to_netcdf(path)

        ours, theirs = self._read_both_ways(path)

        chp = next(each for each in ours.components if each.name == "chp")
        assert chp.unmapped != {}
        assert self._dump_ported(ours) == self._dump_ported(theirs)
