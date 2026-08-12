"""The vendored registry answers ownership and index columns.

The registry is generated from tz-osemosys and committed; these tests read the
committed artefact, never tz-osemosys itself, which is what proves the runtime
does not depend on it.
"""

from __future__ import annotations

from pathlib import Path

import pytest


@pytest.mark.parametrize(
    ("parameter", "entity"),
    [
        ("CapitalCost", "technology"),
        ("InputActivityRatio", "technology"),
        ("EmissionActivityRatio", "technology"),
        ("TradeRoute", "trade"),
        ("YearSplit", "time_definition"),
        ("DiscountRate", "model"),
    ],
)
def test_the_registry_answers_which_entity_owns_a_parameter(parameter: str, entity: str) -> None:
    from tz_ps_osemosys.registry import entity_for_param

    assert entity_for_param(parameter) == entity


@pytest.mark.parametrize(
    ("parameter", "columns"),
    [
        ("CapitalCost", ("REGION", "TECHNOLOGY", "YEAR")),
        ("TradeRoute", ("REGION", "LINKED_REGION", "FUEL", "YEAR")),
        ("YearSplit", ("TIMESLICE", "YEAR")),
    ],
)
def test_the_registry_answers_a_parameters_index_columns(
    parameter: str, columns: tuple[str, ...]
) -> None:
    from tz_ps_osemosys.registry import columns_for_param

    held = columns_for_param(parameter)
    assert held is not None
    # The trailing VALUE column is data, not an index.
    assert tuple(c for c in held if c != "VALUE") == columns


def test_a_parameter_two_entities_both_declare_is_reported_not_guessed() -> None:
    # tz-osemosys declares RETagTechnology on both the model and the technology,
    # and RETagFuel on both the model and the commodity. Answering with whichever
    # was read last would file the parameter on the wrong entity silently, which
    # is the one thing the registry exists to prevent.
    from tz_ps_osemosys.errors import AmbiguousOwnerError
    from tz_ps_osemosys.registry import entity_for_param, owners_of_param

    assert owners_of_param("RETagTechnology") == ("model", "technology")

    with pytest.raises(AmbiguousOwnerError) as raised:
        entity_for_param("RETagTechnology")
    assert "model" in str(raised.value) and "technology" in str(raised.value)


def test_a_parameter_one_entity_declares_still_answers_plainly() -> None:
    from tz_ps_osemosys.registry import entity_for_param, owners_of_param

    assert entity_for_param("CapitalCost") == "technology"
    assert owners_of_param("CapitalCost") == ("technology",)
    assert owners_of_param("NotAnOsemosysParameter") == ()


@pytest.mark.parametrize(
    ("parameter", "default"),
    [
        ("CapacityFactor", 1.0),
        ("AvailabilityFactor", 1.0),
        ("CapitalCost", 0.00001),
    ],
)
def test_the_registry_answers_a_parameters_default(parameter: str, default: float) -> None:
    # OSeMOSYS data files are sparse: a default clause plus only the values that
    # differ. The default has to come from somewhere, and tz-osemosys declares
    # one on each field.
    from tz_ps_osemosys.registry import default_for_param

    assert default_for_param(parameter) == default


@pytest.mark.parametrize(
    "artefact",
    [
        '{"entities": ',
        '{"source": "tz-osemosys"}',
        '{"entities": []}',
        '{"entities": {"technology": 3}}',
        '{"entities": {"technology": {"CapitalCost": 3}}}',
        '{"entities": {"technology": {"CapitalCost": {"default": 0}}}}',
        '{"entities": {"technology": {"CapitalCost": {"columns": "REGION"}}}}',
    ],
)
def test_a_hand_edited_registry_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, artefact: str
) -> None:
    # Every parameter placement depends on the artefact, so a malformed one is
    # refused rather than half-read.
    from tz_ps_osemosys import registry
    from tz_ps_osemosys.errors import UnreadableRegistryError

    broken = tmp_path / "osemosys.gen.json"
    broken.write_text(artefact)
    monkeypatch.setattr(registry, "_ARTEFACT", broken)
    registry.load_registry.cache_clear()
    registry._by_parameter.cache_clear()

    with pytest.raises(UnreadableRegistryError, match="osemosys-registry"):
        registry.entity_for_param("CapitalCost")

    registry.load_registry.cache_clear()
    registry._by_parameter.cache_clear()
