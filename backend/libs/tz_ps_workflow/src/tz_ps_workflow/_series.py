from __future__ import annotations

from collections.abc import Sequence

from pydantic import BaseModel, ConfigDict, model_validator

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

    @model_validator(mode="after")
    def _validate_one_value_for_each_time_label(self) -> HourlySeries:
        if len(self.timesteps) != len(self.values):
            raise ValueError(
                f"an hourly series holds one value for each time label, and this one holds "
                f"{len(self.timesteps)} time labels and {len(self.values)} values"
            )
        return self

    def validate_timesteps(self, timesteps: Sequence[str]) -> None:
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
