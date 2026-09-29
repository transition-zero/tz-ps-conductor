from __future__ import annotations

import pytest
from pydantic import ValidationError
from tz_ps_http.schemas import NetworkCreate

_A_YEAR_OF_HOURS = 8_760


def test_a_repeated_timestep_is_refused() -> None:
    with pytest.raises(ValidationError, match="not unique"):
        NetworkCreate(name="baseline", framework="pypsa", timesteps=["t0", "t1", "t0"])


def test_the_refusal_names_every_repeated_label() -> None:
    with pytest.raises(ValidationError, match=r"\['t0', 't1'\]"):
        NetworkCreate(name="baseline", framework="pypsa", timesteps=["t0", "t1", "t0", "t1"])


def test_a_padded_timestep_is_refused_as_text_rather_than_as_a_name() -> None:
    with pytest.raises(ValidationError) as refused:
        NetworkCreate(name="baseline", framework="pypsa", timesteps=[" t0"])

    assert refused.value.errors()[0]["msg"] == (
        "Value error, ' t0' has leading/trailing whitespace"
    )


def test_a_year_of_hourly_labels_is_accepted() -> None:
    """Counted in one pass. A scan per label makes this 76 million comparisons, which is
    the size a network built for an uploaded series actually has."""
    labels = [f"t{index}" for index in range(_A_YEAR_OF_HOURS)]

    built = NetworkCreate(name="baseline", framework="pypsa", timesteps=labels)

    assert len(built.timesteps) == _A_YEAR_OF_HOURS
