from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from functools import cached_property
from typing import Any

from tz_ps_models.component import ComponentKey, ComponentModel
from tz_ps_models.component_bodies import serialize_write_bodies
from tz_ps_models.errors import PartialNetworkError
from tz_ps_models.framework import Framework
from tz_ps_models.network import (
    NetworkDocument,
    NetworkModel,
    NetworkRecord,
    parse_network_without_series,
)
from tz_ps_models.references import Referrer, list_dependents, list_referrers
from tz_ps_models.series_table import HeldSeries


@dataclass(frozen=True)
class NetworkNoSeries:
    """One stored version of a network without its series' numbers: each component with
    its constants and curves, and each input series by its length alone.

    It offers no ``NetworkModel``, because one holding no series would save, solve or
    copy as a network that has none.
    """

    record: NetworkRecord
    series: tuple[HeldSeries, ...]
    _document: Mapping[str, Any] = field(repr=False, compare=False)
    component_total: int | None = None
    """As ``NetworkDocument.component_total``: set, this holds one page of components."""

    @cached_property
    def _model(self) -> NetworkModel:
        """Built on first use, so a caller that reads ``bodies`` alone builds no model."""
        return parse_network_without_series(self._document)

    @property
    def results_model(self) -> NetworkModel:
        """For reading the results a solve left, never to save, solve or copy: it holds no
        series' numbers."""
        return self._model

    @cached_property
    def bodies(self) -> tuple[dict[str, Any], ...]:
        """Each component as ``ComponentModel.serialize_write_body`` writes it."""
        return serialize_write_bodies(self._document)

    @property
    def name(self) -> str:
        return self.record.key.name

    @property
    def components(self) -> tuple[ComponentModel, ...]:
        return self._model.components

    def list_components(self, component_type: str) -> list[ComponentModel]:
        return self._model.list_components(component_type)

    def list_referrers(self, component_type: str, name: str) -> list[Referrer]:
        """As ``Network.list_referrers``. Raises PartialNetworkError on a page."""
        self._validate_whole("what refers to a component")
        if not Framework.is_registered(self.record.framework_name):
            return []
        return list_referrers(
            self.components,
            Framework.get(self.record.framework_name).component_types,
            ComponentKey(name=name, component_type=component_type),
        )

    def list_dependents(self, component_type: str, name: str) -> list[ComponentKey]:
        """As ``Network.list_dependents``. Raises PartialNetworkError on a page."""
        self._validate_whole("what depends on a component")
        if not Framework.is_registered(self.record.framework_name):
            return []
        return list_dependents(
            self.components,
            Framework.get(self.record.framework_name).component_types,
            ComponentKey(name=name, component_type=component_type),
        )

    def _validate_whole(self, question: str) -> None:
        if self.component_total is not None:
            raise PartialNetworkError(
                f"a page of the components of network {self.name!r} cannot answer {question}"
            )


def parse_network_no_series(stored: NetworkDocument) -> NetworkNoSeries:
    return NetworkNoSeries(
        stored.record,
        stored.series,
        stored.document,
        stored.component_total,
    )
