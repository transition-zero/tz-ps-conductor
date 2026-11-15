from __future__ import annotations

from collections.abc import Sequence

from pydantic import BaseModel, ConfigDict, field_validator
from tz_ps_models import validate_storable_text

from tz_ps_workflow.errors import TimestepsMismatchError


class HourlySeries(BaseModel):
    """One value for each time label of a network, as a step output.

    A step that reads one matches it to the network by time label. The labels must be the
    network's own, in the network's order: nothing in the composer sorts timesteps or a
    series, so a series in another order is a fault, not something to repair.

    It is declared in a module that defines no step, so a workflow cannot hold one as a
    written argument; a year of hours would put 8,760 numbers in the generated module.
    """

    model_config = ConfigDict(frozen=True)

    timesteps: tuple[str, ...]
    values: tuple[float, ...]

    # The annotation stays a plain `str`: `is_step_output_type` does not strip an
    # `Annotated`, so `StorableText` would stop a step from returning this type.
    @field_validator("timesteps")
    @classmethod
    def _validate_timesteps_are_storable(cls, timesteps: tuple[str, ...]) -> tuple[str, ...]:
        for label in timesteps:
            validate_storable_text(label)
        return timesteps

    def validate_timesteps(self, timesteps: Sequence[str]) -> None:
        """Raises ``TimestepsMismatchError`` when this series does not line up with the
        time labels it is read against, including when it holds the wrong count of
        values. ``model_construct`` builds a recorded series without a validator, so this
        is the one check every reader runs."""
        if len(self.values) != len(self.timesteps):
            raise TimestepsMismatchError(
                f"the series holds {len(self.timesteps)} time labels and {len(self.values)} "
                "values, and it holds one value for each time label"
            )
        if len(self.timesteps) != len(timesteps):
            raise TimestepsMismatchError(
                f"the series holds {len(self.timesteps)} time labels, and it is read against "
                f"{len(timesteps)}"
            )
        difference = self._find_first_difference(timesteps)
        if difference is not None:
            index, held, read_against = difference
            raise TimestepsMismatchError(
                f"the series holds the time label {held!r} at index {index}, and it is read "
                f"against {read_against!r}"
            )

    def _find_first_difference(self, timesteps: Sequence[str]) -> tuple[int, str, str] | None:
        pairs = enumerate(zip(self.timesteps, timesteps, strict=True))
        return next(((index, held, other) for index, (held, other) in pairs if held != other), None)
