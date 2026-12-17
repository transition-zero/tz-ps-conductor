from __future__ import annotations

import copy
import json
import pickle
from types import MappingProxyType
from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import (
    KNOWN_FEATURES,
    NetworkAwaitingSeries,
    NetworkModel,
    UnknownFeatureError,
    parse_network_without_series,
)
from tz_ps_models.dimensions import DimensionLabel, NetworkDimension

_SCENARIOS = NetworkDimension(
    name="scenario",
    labels=(DimensionLabel(key="low", name="Low"), DimensionLabel(key="high", name="High")),
    data={"weight": (0.4, 0.6)},
)

# The exact dump of a network with no dimension, as it stood before the list existed.
_DUMP_WITH_NO_DIMENSION = (
    '{"name": "n", "framework_name": "no_such_framework", "project_name": "p", '
    '"description": "", "status": "not_run", "metadata": {}, "timesteps": ["t0"], '
    '"constraints": [], "derived_values": [], '
    '"components": [{"component_type": "Bus", "name": "b"}], "parameters": []}'
)


# What ``hash_content`` answered for ``_build_network(_SCENARIOS)`` before the list existed.
_HASH_BEFORE_THE_LIST = "579cde7a27d9719c5cdb08e2a566cb3a86be9954bbd4e3006e08bf6155532b4f"


def _build_document(**added: Any) -> dict[str, Any]:
    return {**json.loads(_DUMP_WITH_NO_DIMENSION), **added}


def _build_network(*dimensions: NetworkDimension) -> NetworkModel:
    network: NetworkModel = NetworkModel.model_validate(_build_document())
    network.dimensions = dimensions
    return network


def test_the_build_knows_the_dimensions_feature() -> None:
    assert frozenset({"dimensions"}) == KNOWN_FEATURES


class TestTheListANetworkWrites:
    def test_a_network_with_a_dimension_requires_dimensions(self) -> None:
        network = _build_network(_SCENARIOS)

        assert network.requires == ("dimensions",)
        assert network.serialize_with_series_lengths()["requires"] == ["dimensions"]
        assert network.model_dump(mode="json")["requires"] == ["dimensions"]

    def test_a_network_with_no_dimension_dumps_as_it_did_before_the_list_existed(self) -> None:
        network = _build_network()

        assert network.requires == ()
        assert json.dumps(network.serialize_with_series_lengths()) == _DUMP_WITH_NO_DIMENSION
        assert json.dumps(network.model_dump(mode="json")) == _DUMP_WITH_NO_DIMENSION

    def test_removing_every_dimension_removes_the_list(self) -> None:
        network = _build_network(_SCENARIOS)

        network.set_dimensions(())

        assert "requires" not in network.serialize_with_series_lengths()

    def test_a_dump_with_the_list_parses_to_an_equal_network(self) -> None:
        network = _build_network(_SCENARIOS)

        parsed = NetworkModel.model_validate(network.model_dump(mode="json"))

        assert parsed == network
        assert parsed.requires == ("dimensions",)

    def test_the_content_hash_is_the_one_from_before_the_list_existed(self) -> None:
        assert _build_network(_SCENARIOS).hash_content() == _HASH_BEFORE_THE_LIST


class TestACallerCannotSetTheList:
    def test_a_list_the_document_gives_is_not_kept(self) -> None:
        network = NetworkModel.model_validate(_build_document(requires=["dimensions"]))

        assert network.requires == ()
        assert "requires" not in network.serialize_with_series_lengths()

    def test_a_document_with_a_dimension_and_no_list_still_writes_the_list(self) -> None:
        document = _build_network(_SCENARIOS).model_dump(mode="json")
        del document["requires"]

        network = NetworkModel.model_validate(document)

        assert network.serialize_with_series_lengths()["requires"] == ["dimensions"]

    def test_the_constructor_does_not_keep_a_list(self) -> None:
        network = NetworkModel(name="n", framework_name="f", requires=["dimensions"])  # type: ignore[call-arg]

        assert network.requires == ()

    def test_the_list_cannot_be_assigned(self) -> None:
        network = _build_network(_SCENARIOS)

        with pytest.raises((AttributeError, ValueError)):
            network.requires = ("attachments",)  # type: ignore[misc]

        assert network.requires == ("dimensions",)


class TestADocumentThatRequiresAFeatureTheBuildLacks:
    def test_the_refusal_names_the_feature_and_the_network(self) -> None:
        with pytest.raises(UnknownFeatureError) as refused:
            NetworkModel.model_validate(_build_document(requires=["attachments"]))

        assert refused.value.features == ("attachments",)
        assert str(refused.value) == (
            "network 'p/n' needs the feature 'attachments', which this version of Conductor "
            "does not have. Open it with a newer version."
        )

    def test_a_known_feature_beside_it_is_not_named(self) -> None:
        with pytest.raises(UnknownFeatureError) as refused:
            NetworkModel.model_validate(_build_document(requires=["dimensions", "attachments"]))

        assert refused.value.features == ("attachments",)

    def test_every_unknown_feature_is_named(self) -> None:
        document = _build_document(requires=["snapshot_periods", "dimensions", "attachments"])

        with pytest.raises(UnknownFeatureError) as refused:
            NetworkModel.model_validate(document)

        assert refused.value.features == ("snapshot_periods", "attachments")
        assert str(refused.value) == (
            "network 'p/n' needs the features 'snapshot_periods' and 'attachments', which this "
            "version of Conductor does not have. Open it with a newer version."
        )

    def test_a_network_in_no_project_is_named_alone(self) -> None:
        document = _build_document(requires=["attachments"], project_name="")

        with pytest.raises(UnknownFeatureError, match="^network 'n' needs the feature"):
            NetworkModel.model_validate(document)

    def test_the_refusal_comes_before_the_refusal_of_a_key_the_model_does_not_know(self) -> None:
        document = _build_document(requires=["attachments"], attachments=[{"name": "a.h5"}])

        with pytest.raises(UnknownFeatureError):
            NetworkModel.model_validate(document)

    def test_the_refusal_is_not_a_validation_error(self) -> None:
        with pytest.raises(UnknownFeatureError) as refused:
            NetworkModel.model_validate(_build_document(requires=["attachments"]))

        assert not isinstance(refused.value, ValidationError)

    @pytest.mark.parametrize(
        "parse",
        [
            parse_network_without_series,
            NetworkAwaitingSeries.parse,
            lambda document: NetworkModel.parse_with_series_values(document, {}),
        ],
        ids=["without-series", "awaiting-series", "with-series-values"],
    )
    def test_every_parse_of_a_stored_document_refuses_it(self, parse: Any) -> None:
        with pytest.raises(UnknownFeatureError):
            parse(_build_document(requires=["attachments"]))

    def test_a_list_of_known_features_is_read(self) -> None:
        document = _build_network(_SCENARIOS).model_dump(mode="json")

        assert NetworkModel.model_validate(document).dimensions == (_SCENARIOS,)


class TestAMappingThatIsNotADict:
    def test_a_list_of_known_features_is_read_as_from_a_dict(self) -> None:
        document = _build_document(requires=["dimensions"])

        read = NetworkModel.model_validate(MappingProxyType(document))

        assert read == NetworkModel.model_validate(document)

    def test_a_feature_the_build_lacks_is_refused_by_name(self) -> None:
        document = MappingProxyType(_build_document(requires=["attachments"]))

        with pytest.raises(UnknownFeatureError, match="'attachments'"):
            NetworkModel.model_validate(document)

    def test_a_malformed_list_is_refused_as_from_a_dict(self) -> None:
        document = MappingProxyType(_build_document(requires="dimensions"))

        with pytest.raises(ValidationError, match="requires must be a list of feature names"):
            NetworkModel.model_validate(document)


class TestTheOtherEntryPoints:
    def test_the_constructor_reports_a_feature_the_build_lacks_as_a_validation_error(
        self,
    ) -> None:
        with pytest.raises(ValidationError, match="needs the feature 'attachments'") as refused:
            NetworkModel(**_build_document(requires=["attachments"]))

        assert not isinstance(refused.value, UnknownFeatureError)

    def test_the_json_entry_point_reports_it_in_the_same_way(self) -> None:
        document = json.dumps(_build_document(requires=["attachments"]))

        with pytest.raises(ValidationError, match="needs the feature 'attachments'"):
            NetworkModel.model_validate_json(document)


class TestAMalformedList:
    @pytest.mark.parametrize(
        "held",
        ["attachments", {"attachments": True}, [1], [["attachments"]], None, 3],
        ids=["text", "mapping", "number-entry", "nested-list", "null", "number"],
    )
    def test_it_is_refused_as_any_malformed_key_is(self, held: Any) -> None:
        with pytest.raises(ValidationError) as refused:
            NetworkModel.model_validate(_build_document(requires=held))

        assert "requires must be a list of feature names" in str(refused.value)


class TestTheError:
    def test_it_survives_a_pickle_round_trip_and_a_copy(self) -> None:
        error = UnknownFeatureError(("attachments", "snapshot_periods"), "p/n")

        for rebuilt in (pickle.loads(pickle.dumps(error)), copy.copy(error)):
            assert rebuilt.features == error.features
            assert str(rebuilt) == str(error)

    def test_it_refuses_an_empty_list_of_features(self) -> None:
        with pytest.raises(ValueError, match="at least one feature"):
            UnknownFeatureError((), "p/n")
