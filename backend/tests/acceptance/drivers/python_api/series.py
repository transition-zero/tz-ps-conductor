from __future__ import annotations

import json
from collections.abc import Collection, Mapping, Sequence
from typing import TYPE_CHECKING, Any

from tz_ps_datawarehouse import SeriesChangeRefusedError
from tz_ps_models import VersionId

from tests.acceptance.drivers import series_changes, series_reads
from tests.acceptance.drivers.python_api.project import get_project
from tz_ps_conductor import (
    ComponentNotFoundError,
    NetworkNotFoundError,
    NetworkNotSolvedError,
    SeriesNotFoundError,
    VersionNotFoundError,
)
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import discover_frameworks
from tz_ps_conductor.series_patch import SeriesItem, SeriesPatch, SeriesWriteSummary

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import (
        SeriesChangeRefusal,
        SeriesKey,
        SeriesNarrowing,
        SeriesRefusal,
        SnapshotWindow,
        VersionChoice,
    )
    from tz_ps_conductor import Project

_REFUSALS: Mapping[SeriesRefusal, type[Exception]] = {
    "version": VersionNotFoundError,
    "network": NetworkNotFoundError,
    "series": SeriesNotFoundError,
    "component": ComponentNotFoundError,
    "results": NetworkNotSolvedError,
}
_CAUGHT = tuple(_REFUSALS.values())
_TITLE = "change series"


class PythonSeriesDriver:
    def __init__(self) -> None:
        # A notebook discovers the frameworks on its first registry read, which the test
        # process turns off, so a scenario run alone would find no framework.
        discover_frameworks()
        self._project = ""
        self._network = ""
        self._noted: VersionId | None = None
        self._answer: dict[str, Any] | str | None = None
        self._refusal: Exception | None = None
        self._spellings: ComponentTypeSpellings | None = None
        self._before: VersionId | None = None
        self._changed: tuple[str, str] = ("", "")
        self._changed_spellings: ComponentTypeSpellings | None = None
        self._change: SeriesWriteSummary | None = None

    def note_version(self, project: str, network: str) -> None:
        self._set_network(project, network)
        self._noted = self._choose_version("current")

    def read(
        self,
        project: str,
        network: str,
        narrowing: SeriesNarrowing,
        version: VersionChoice | None,
        window: SnapshotWindow | None,
        *,
        of_outputs: bool = False,
    ) -> None:
        self._hold(project, network)

        def read_body() -> dict[str, Any]:
            offset, limit = window or (0, None)
            held = self._get_project()
            read = (held.read_output_series if of_outputs else held.read_series)(
                network,
                version_id=self._find_version(version),
                url_tokens=[self._find_url_token(kind) for kind in narrowing.component_types],
                attributes=narrowing.attributes,
                component_names=narrowing.components,
                offset=offset,
                limit=limit,
            )
            body: dict[str, Any] = json.loads(b"".join(read.iterate_json()))
            return body

        self._answer_with(read_body)

    def read_one(
        self,
        project: str,
        network: str,
        key: SeriesKey,
        version: VersionChoice | None,
        window: SnapshotWindow | None,
        *,
        of_outputs: bool = False,
    ) -> None:
        self._hold(project, network)
        component_type, name, attribute = key

        def read_body() -> dict[str, Any]:
            offset, limit = window or (0, None)
            held = self._get_project()
            read = (held.read_output_series_item if of_outputs else held.read_series_item)(
                network,
                SeriesItem(self._find_url_token(component_type), attribute, name),
                version_id=self._find_version(version),
                offset=offset,
                limit=limit,
            )
            body: dict[str, Any] = json.loads(b"".join(read.iterate_item_json()))
            return body

        self._answer_with(read_body)

    def list_series(
        self, project: str, network: str, narrowing: SeriesNarrowing, version: VersionChoice | None
    ) -> None:
        self._hold(project, network)

        def list_lengths() -> dict[str, Any]:
            index = self._get_project().get_series_index(
                network,
                version_id=self._find_version(version),
                url_tokens=[self._find_url_token(kind) for kind in narrowing.component_types],
                attributes=narrowing.attributes,
                component_names=narrowing.components,
            )
            series: dict[str, dict[str, dict[str, int]]] = {}
            for held in index.series:
                token = self._find_url_token(held.identity.component_type)
                by_attribute = series.setdefault(token, {})
                by_attribute.setdefault(held.identity.attribute, {})[
                    held.identity.component_name
                ] = held.length
            return {"version_id": index.record.version.version_id, "series": series}

        self._answer_with(list_lengths)

    def download_sheet(
        self,
        project: str,
        network: str,
        component_type: str,
        attribute: str,
        components: Sequence[str],
        version: VersionChoice | None,
    ) -> None:
        self._hold(project, network)

        def read_sheet() -> str:
            written = self._get_project().read_series_csv(
                network,
                url_token=self._find_url_token(component_type),
                attribute=attribute,
                component_names=components,
                version_id=self._choose_version(version or "current"),
            )
            return b"".join(written.iterate_csv()).decode("utf-8")

        self._answer_with(read_sheet)

    def confirm_read(
        self, series: Mapping[SeriesKey, Sequence[float]], snapshots: Sequence[str]
    ) -> None:
        body = self._get_body()
        series_reads.confirm_read(
            series_reads.read_held(body, self._list_component_types(self._get_spellings())),
            body["timesteps"],
            series,
            snapshots,
        )

    def confirm_read_holds_only(self, keys: Collection[SeriesKey]) -> None:
        held = series_reads.read_held(
            self._get_body(), self._list_component_types(self._get_spellings())
        )
        series_reads.confirm_holds_only(held, keys, "read")

    def confirm_read_one(self, values: Sequence[float], snapshots: Sequence[str]) -> None:
        body = self._get_body()
        series_reads.confirm_read_one(body["values"], body["timesteps"], values, snapshots)

    def confirm_listed(self, lengths: Mapping[SeriesKey, int]) -> None:
        held = series_reads.read_held(
            self._get_body(), self._list_component_types(self._get_spellings())
        )
        series_reads.confirm_listed(held, lengths)

    def confirm_listed_only(self, keys: Collection[SeriesKey]) -> None:
        held = series_reads.read_held(
            self._get_body(), self._list_component_types(self._get_spellings())
        )
        series_reads.confirm_holds_only(held, keys, "list")

    def confirm_version(self, version: VersionChoice) -> None:
        expected = self._choose_version(version)
        found = self._get_body()["version_id"]
        if found != expected:
            raise AssertionError(f"expected the answer of version {expected!r}, found {found!r}")

    def confirm_refused(self, refusal: SeriesRefusal) -> None:
        if not isinstance(self._refusal, _REFUSALS[refusal]):
            raise AssertionError(
                f"expected a refusal of {_REFUSALS[refusal].__name__}, found {self._refusal!r}"
            )

    def confirm_sheet(
        self, columns: Mapping[str, Sequence[float]], snapshots: Sequence[str]
    ) -> None:
        series_reads.confirm_sheet(self._get_sheet(), columns, snapshots)

    def confirm_sheet_guards(self, texts: Sequence[str]) -> None:
        series_reads.confirm_sheet_guards(self._get_sheet(), texts)

    def sets(self, project: str, network: str, series: Mapping[SeriesKey, Sequence[float]]) -> None:
        self._set_network(project, network)
        patch: dict[str, dict[str, dict[str, Sequence[float] | None]]] = {}
        for (component_type, name, attribute), values in series.items():
            token = self._find_url_token(component_type)
            patch.setdefault(token, {}).setdefault(attribute, {})[name] = list(values)
        self._write_change(patch)

    def clears(self, project: str, network: str, key: SeriesKey, *, as_empty: bool) -> None:
        self._set_network(project, network)
        component_type, name, attribute = key
        token = self._find_url_token(component_type)
        self._write_change({token: {attribute: {name: [] if as_empty else None}}})

    def confirm_new_version(self) -> None:
        written = self._get_change()
        current = self._get_current_version(*self._changed)
        version = written.version
        found = (written.created, version.parent_version_id, version.version_id)
        if (
            found[:2] != (True, self._before)
            or version.version_id == self._before
            or version.version_id != current
        ):
            raise AssertionError(
                f"expected a new current version after {self._before!r}, found "
                f"(created, parent, version) {found} with {current!r} current"
            )

    def confirm_no_new_version(self) -> None:
        written = self._get_change()
        found = (
            written.created,
            written.version.version_id,
            self._get_current_version(*self._changed),
        )
        if found != (False, self._before, self._before):
            raise AssertionError(
                f"expected no new version after {self._before!r}, found "
                f"(created, answered, current) {found}"
            )

    def confirm_changed(
        self, changed: Collection[SeriesKey], unchanged: Collection[SeriesKey]
    ) -> None:
        written = self._get_change()
        if self._changed_spellings is None:
            raise AssertionError("expected a series change, found none")
        types = self._list_component_types(self._changed_spellings)

        def keys(items: Sequence[SeriesItem]) -> list[SeriesKey]:
            return [(types[item.url_token], item.component_name, item.attribute) for item in items]

        series_changes.confirm_changed(
            keys(written.changed), keys(written.unchanged), changed, unchanged
        )

    def confirm_change_refused(self, key: SeriesKey, refusal: SeriesChangeRefusal) -> None:
        if not isinstance(self._refusal, SeriesChangeRefusedError):
            raise AssertionError(
                f"expected a SeriesChangeRefusedError, found {self._refusal or self._change!r}"
            )
        series_changes.confirm_refused_for(
            [(refused.identifier, refused.reason) for refused in self._refusal.refused],
            key,
            refusal,
        )
        current = self._get_current_version(*self._changed)
        if current != self._before:
            raise AssertionError(
                f"expected the network still at {self._before!r}, found {current!r}"
            )

    def _write_change(self, patch: SeriesPatch) -> None:
        self._changed, self._changed_spellings = (
            (self._project, self._network),
            self._get_spellings(),
        )
        self._before = self._get_current_version(*self._changed)
        self._change, self._refusal = None, None
        try:
            self._change = self._get_project().write_series(self._network, patch, title=_TITLE)
        except SeriesChangeRefusedError as refusal:
            self._refusal = refusal

    def _get_change(self) -> SeriesWriteSummary:
        if self._change is None:
            raise AssertionError(f"expected a series change, found {self._refusal!r}")
        return self._change

    def _hold(self, project: str, network: str) -> None:
        self._set_network(project, network)
        self._answer, self._refusal = None, None

    def _set_network(self, project: str, network: str) -> None:
        self._project, self._network = project, network
        self._spellings = None

    def _answer_with(self, call: Any) -> None:
        try:
            self._answer = call()
        except _CAUGHT as refusal:
            self._refusal = refusal

    def _get_project(self) -> Project:
        return get_project(self._project)

    def _get_spellings(self) -> ComponentTypeSpellings:
        """A network the project does not hold is spelled as PyPSA, so a read of it reaches
        the library and is refused there."""
        if self._spellings is None:
            try:
                framework = self._get_project().get_network_record(self._network).framework_name
            except NetworkNotFoundError:
                framework = "PyPSA"
            self._spellings = ComponentTypeSpellings.build_for_framework(framework)
        return self._spellings

    def _find_url_token(self, component_type: str) -> str:
        return self._get_spellings().get_declared_type(component_type).url_token

    def _list_component_types(self, spellings: ComponentTypeSpellings) -> dict[str, str]:
        return {declared.url_token: declared.name for declared in spellings.declared_types}

    def _find_version(self, version: VersionChoice | None) -> VersionId | None:
        return None if version is None else self._choose_version(version)

    def _choose_version(self, version: VersionChoice) -> VersionId:
        if version == "missing":
            return VersionId(series_reads.MISSING_VERSION)
        if version == "noted":
            if self._noted is None:
                raise AssertionError("expected a version noted, found none")
            return self._noted
        if version == "current":
            return self._get_current_version(self._project, self._network)
        held = [info.version_id for info in self._get_project().list_versions(self._network)]
        if version == "before last change" and len(held) >= 2:
            return held[-2]
        raise AssertionError(f"expected the network to hold the version {version!r}, found {held}")

    def _get_current_version(self, project: str, network: str) -> VersionId:
        return get_project(project).get_network_record(network).version.version_id

    def _get_body(self) -> dict[str, Any]:
        if not isinstance(self._answer, dict):
            raise AssertionError(f"expected a series read, found {self._refusal!r}")
        return self._answer

    def _get_sheet(self) -> str:
        if not isinstance(self._answer, str):
            raise AssertionError(f"expected a sheet, found {self._refusal!r}")
        return self._answer
