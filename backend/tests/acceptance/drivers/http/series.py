from __future__ import annotations

import math
from collections.abc import Collection, Mapping, Sequence
from typing import TYPE_CHECKING, Any

import httpx

from tests.acceptance.drivers import series_changes, series_reads
from tests.acceptance.drivers.http.api import HttpDriver, expect

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import (
        SeriesChangeRefusal,
        SeriesKey,
        SeriesNarrowing,
        SeriesRefusal,
        SnapshotWindow,
        VersionChoice,
    )

_PROBLEMS: Mapping[SeriesRefusal, str] = {
    "version": "/problems/version-not-found",
    "network": "/problems/network-not-found",
    "series": "/problems/series-not-found",
    "component": "/problems/component-not-found",
    "results": "/problems/network-not-solved",
}
_STATUSES: Mapping[SeriesRefusal, int] = {"results": httpx.codes.CONFLICT}


_REFUSED_CHANGE = "/problems/invalid-uploaded-series"
_SPELLING_BY_NON_FINITE = {math.inf: "Infinity", -math.inf: "-Infinity"}


class HttpSeriesDriver(HttpDriver):
    def __init__(self, base_url: str) -> None:
        super().__init__(base_url)
        self._path = ""
        self._noted: str | None = None
        self._answer: httpx.Response | None = None
        self._before: str | None = None
        self._changed_path = ""
        self._change: httpx.Response | None = None

    def note_version(self, project: str, network: str) -> None:
        self._noted = self._choose_version(self._find_path(project, network), "current")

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
        path = self._find_path(project, network)
        params = self._build_narrowing(path, narrowing) | self._build_window(window)
        self._send_read(f"{_build_series_path(path, of_outputs)}", path, version, params)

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
        path = self._find_path(project, network)
        component_type, name, attribute = key
        token = self._find_url_token(path, component_type)
        item = f"{_build_series_path(path, of_outputs)}/{token}/{attribute}/{name}"
        self._send_read(item, path, version, self._build_window(window))

    def list_series(
        self, project: str, network: str, narrowing: SeriesNarrowing, version: VersionChoice | None
    ) -> None:
        path = self._find_path(project, network)
        self._send_read(
            f"{path}/series:index", path, version, self._build_narrowing(path, narrowing)
        )

    def download_sheet(
        self,
        project: str,
        network: str,
        component_type: str,
        attribute: str,
        components: Sequence[str],
        version: VersionChoice | None,
    ) -> None:
        path = self._find_path(project, network)
        body = {
            "type": self._find_url_token(path, component_type),
            "attribute": attribute,
            "components": list(components),
            "version": self._find_sheet_version(path, version),
        }
        self._answer = self._send("POST", f"{path}/series:csv", json=body)

    def confirm_read(
        self, series: Mapping[SeriesKey, Sequence[float]], snapshots: Sequence[str]
    ) -> None:
        body = self._get_body()
        series_reads.confirm_read(
            series_reads.read_held(body, self._list_component_types(self._path)),
            body["timesteps"],
            series,
            snapshots,
        )

    def confirm_read_holds_only(self, keys: Collection[SeriesKey]) -> None:
        held = series_reads.read_held(self._get_body(), self._list_component_types(self._path))
        series_reads.confirm_holds_only(held, keys, "read")

    def confirm_read_one(self, values: Sequence[float], snapshots: Sequence[str]) -> None:
        body = self._get_body()
        series_reads.confirm_read_one(body["values"], body["timesteps"], values, snapshots)

    def confirm_listed(self, lengths: Mapping[SeriesKey, int]) -> None:
        held = series_reads.read_held(self._get_body(), self._list_component_types(self._path))
        series_reads.confirm_listed(held, lengths)

    def confirm_listed_only(self, keys: Collection[SeriesKey]) -> None:
        held = series_reads.read_held(self._get_body(), self._list_component_types(self._path))
        series_reads.confirm_holds_only(held, keys, "list")

    def confirm_version(self, version: VersionChoice) -> None:
        answer = self._get_answer(httpx.codes.OK)
        expected = self._choose_version(self._path, version)
        found = (answer.json()["version_id"], answer.headers.get("ETag"))
        if found != (expected, f'"{expected}"'):
            raise AssertionError(f"expected the answer of version {expected!r}, found {found}")

    def confirm_refused(self, refusal: SeriesRefusal) -> None:
        answer = self._get_answer(_STATUSES.get(refusal, httpx.codes.NOT_FOUND))
        found = answer.json().get("type")
        if found != _PROBLEMS[refusal]:
            raise AssertionError(f"expected a refusal of {_PROBLEMS[refusal]}, found {found}")

    def confirm_sheet(
        self, columns: Mapping[str, Sequence[float]], snapshots: Sequence[str]
    ) -> None:
        series_reads.confirm_sheet(self._get_sheet(), columns, snapshots)

    def confirm_sheet_guards(self, texts: Sequence[str]) -> None:
        series_reads.confirm_sheet_guards(self._get_sheet(), texts)

    def sets(self, project: str, network: str, series: Mapping[SeriesKey, Sequence[float]]) -> None:
        path = self._find_path(project, network)
        body: dict[str, dict[str, dict[str, list[float | str] | None]]] = {}
        for (component_type, name, attribute), values in series.items():
            token = self._find_url_token(path, component_type)
            body.setdefault(token, {}).setdefault(attribute, {})[name] = _spell(values)
        self._send_change(path, body)

    def clears(self, project: str, network: str, key: SeriesKey, *, as_empty: bool) -> None:
        path = self._find_path(project, network)
        component_type, name, attribute = key
        token = self._find_url_token(path, component_type)
        self._send_change(path, {token: {attribute: {name: [] if as_empty else None}}})

    def confirm_new_version(self) -> None:
        written = self._get_change()
        current = self._choose_version(self._changed_path, "current")
        found = (written["created"], written["parent_version_id"], written["version_id"])
        if (
            found[:2] != (True, self._before)
            or found[2] in {self._before, None}
            or (found[2] != current)
        ):
            raise AssertionError(
                f"expected a new current version after {self._before!r}, found "
                f"(created, parent, version) {found} with {current!r} current"
            )

    def confirm_no_new_version(self) -> None:
        written = self._get_change()
        current = self._choose_version(self._changed_path, "current")
        found = (written["created"], written["version_id"], current)
        if found != (False, self._before, self._before):
            raise AssertionError(
                f"expected no new version after {self._before!r}, found "
                f"(created, answered, current) {found}"
            )

    def confirm_changed(
        self, changed: Collection[SeriesKey], unchanged: Collection[SeriesKey]
    ) -> None:
        written = self._get_change()
        types = self._list_component_types(self._changed_path)

        def keys(refs: list[dict[str, str]]) -> list[SeriesKey]:
            return [(types[ref["type"]], ref["component"], ref["attribute"]) for ref in refs]

        series_changes.confirm_changed(
            keys(written["changed"]), keys(written["unchanged"]), changed, unchanged
        )

    def confirm_change_refused(self, key: SeriesKey, refusal: SeriesChangeRefusal) -> None:
        if self._change is None:
            raise AssertionError("expected a series change, found none")
        problem = self._change.json()
        if (
            self._change.status_code != httpx.codes.UNPROCESSABLE_ENTITY
            or problem.get("type") != _REFUSED_CHANGE
        ):
            raise AssertionError(
                f"expected a refusal of {_REFUSED_CHANGE}, found "
                f"{self._change.status_code}: {self._change.text}"
            )
        series_changes.confirm_refused_for(
            [(error["location"], error["message"]) for error in problem["errors"]], key, refusal
        )
        current = self._choose_version(self._changed_path, "current")
        if current != self._before:
            raise AssertionError(
                f"expected the network still at {self._before!r}, found {current!r}"
            )

    def _send_change(self, path: str, body: dict[str, Any]) -> None:
        self._changed_path = path
        self._before = self._choose_version(path, "current")
        self._change = self._send("PATCH", f"{path}/series", json=body)

    def _get_change(self) -> dict[str, Any]:
        if self._change is None:
            raise AssertionError("expected a series change, found none")
        expect(self._change, httpx.codes.OK)
        written: dict[str, Any] = self._change.json()
        return written

    def _find_path(self, project: str, network: str) -> str:
        self._path = f"/projects/{project}/networks/{network}"
        return self._path

    def _send_read(
        self, read: str, path: str, version: VersionChoice | None, params: dict[str, Any]
    ) -> None:
        if version is not None:
            params["version"] = self._choose_version(path, version)
        self._answer = self._send("GET", read, params=params)

    def _build_narrowing(self, path: str, narrowing: SeriesNarrowing) -> dict[str, Any]:
        return {
            "type": [self._find_url_token(path, kind) for kind in narrowing.component_types],
            "attribute": list(narrowing.attributes),
            "component": list(narrowing.components),
        }

    def _build_window(self, window: SnapshotWindow | None) -> dict[str, Any]:
        if window is None:
            return {}
        offset, limit = window
        return {"offset": offset} | ({} if limit is None else {"limit": limit})

    def _find_url_token(self, path: str, component_type: str) -> str:
        self._framework = self._read_framework(path)
        return self._get_url_token(component_type)

    def _list_component_types(self, path: str) -> dict[str, str]:
        self._framework = self._read_framework(path)
        self._get_url_token("Bus")
        return {token: kind for kind, token in self._url_tokens[self._framework].items()}

    def _read_framework(self, path: str) -> str:
        """A network the project does not hold is read as PyPSA, so a read of it reaches the
        server and is refused there."""
        response = self._send("GET", path)
        if response.status_code == httpx.codes.NOT_FOUND:
            return self._framework or "PyPSA"
        expect(response, httpx.codes.OK)
        return str(response.json()["framework"])

    def _find_sheet_version(self, path: str, version: VersionChoice | None) -> str:
        """A sheet names its version. A network the project does not hold has none, so
        the sheet names one it cannot hold, and the server refuses the network."""
        if version is None and self._send("GET", path).status_code == httpx.codes.NOT_FOUND:
            return series_reads.MISSING_VERSION
        return self._choose_version(path, version or "current")

    def _choose_version(self, path: str, version: VersionChoice) -> str:
        if version == "missing":
            return series_reads.MISSING_VERSION
        if version == "noted":
            if self._noted is None:
                raise AssertionError("expected a version noted, found none")
            return self._noted
        if version == "current":
            response = self._send("GET", path)
            expect(response, httpx.codes.OK)
            return str(response.json()["version_id"])
        response = self._send("GET", f"{path}/versions")
        expect(response, httpx.codes.OK)
        held = [item["version_id"] for item in response.json()["items"]]
        if version == "before last change" and len(held) >= 2:
            return str(held[-2])
        raise AssertionError(f"expected the network to hold the version {version!r}, found {held}")

    def _get_answer(self, status: int) -> httpx.Response:
        if self._answer is None:
            raise AssertionError("expected a series read, found none")
        expect(self._answer, status)
        return self._answer

    def _get_body(self) -> dict[str, Any]:
        body: dict[str, Any] = self._get_answer(httpx.codes.OK).json()
        return body

    def _get_sheet(self) -> str:
        answer = self._get_answer(httpx.codes.OK)
        if not answer.headers.get("content-type", "").startswith("text/csv"):
            raise AssertionError(f"expected a CSV sheet, found {answer.headers}")
        return answer.text


def _build_series_path(path: str, of_outputs: bool) -> str:
    return f"{path}/results/series" if of_outputs else f"{path}/series"


def _spell(values: Sequence[float]) -> list[float | str] | None:
    """JSON holds no NaN or infinity as a number, so the API takes them as text."""
    return [
        "NaN" if math.isnan(value) else _SPELLING_BY_NON_FINITE.get(value, value)
        for value in values
    ]
