from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from tz_ps_models import ComponentType


class McpError(Exception):
    """Every refusal a tool answers as a tool error, with this message, rather than as a
    protocol error."""


class TimeAxisError(McpError): ...


class EmptyProjectNameError(McpError):
    def __init__(self) -> None:
        super().__init__("name must be non-empty")


class PathOutsideImportFolderError(McpError):
    def __init__(self, path: str, folder: Path) -> None:
        super().__init__(f"{path} is not inside the import folder {folder}")


class UnreadableImportFileError(McpError):
    def __init__(self, path: Path) -> None:
        super().__init__(f"this server cannot read {path}; check the file's permissions")


class EmptySeriesError(McpError):
    def __init__(self, type_name: str, attribute: str, component: str) -> None:
        super().__init__(
            f"{type_name} {component!r} {attribute} has no values; send one value for each "
            "timestep, or null to remove the series"
        )


class DuplicateSeriesError(McpError):
    def __init__(self, type_name: str, attribute: str, component: str) -> None:
        super().__init__(f"{type_name} {component!r} {attribute} is named more than once")


class SeriesValuesAndPatternError(McpError):
    def __init__(self, type_name: str, attribute: str, component: str) -> None:
        super().__init__(
            f"{type_name} {component!r} {attribute} gives both values and pattern; give one"
        )


class SeriesWithoutValuesError(McpError):
    def __init__(self, type_name: str, attribute: str, component: str) -> None:
        super().__init__(
            f"{type_name} {component!r} {attribute} needs values or a pattern; "
            "values null removes the series"
        )


class ScaleWithoutPatternError(McpError):
    def __init__(self, type_name: str, attribute: str, component: str) -> None:
        super().__init__(f"{type_name} {component!r} {attribute}: scale needs a pattern")


class NonFiniteScaleError(McpError):
    def __init__(self, type_name: str, attribute: str, component: str) -> None:
        super().__init__(f"{type_name} {component!r} {attribute}: scale must be finite")


class EmptyPatternError(McpError):
    def __init__(self, type_name: str, attribute: str, component: str) -> None:
        super().__init__(
            f"{type_name} {component!r} {attribute} pattern has no values; give at least one"
        )


class PatternLongerThanAxisError(McpError):
    def __init__(
        self, type_name: str, attribute: str, component: str, length: int, timesteps: int
    ) -> None:
        super().__init__(
            f"{type_name} {component!r} {attribute} pattern has {length:,} values, "
            f"longer than the {timesteps:,} timesteps of the network"
        )


class NoSeriesGivenError(McpError):
    def __init__(self) -> None:
        super().__init__("give series or files: this call names no series to write")


class UnknownSeriesFileTypeError(McpError):
    def __init__(self, path: Path, extensions: Sequence[str]) -> None:
        super().__init__(
            f"{path.name} is not a series file this server can read; the file's extension "
            f"must be {' or '.join(extensions)}"
        )


class NoComponentsGivenError(McpError):
    def __init__(self) -> None:
        super().__init__("give components or files: this call names no component to add")


class UnknownComponentFileTypeError(McpError):
    def __init__(self, path: Path, extension: str) -> None:
        super().__init__(
            f"{path.name} is not a component file this server can read; the file's extension "
            f"must be {extension}"
        )


class UnknownImportFileTypeError(McpError):
    def __init__(self, path: Path, framework: str, extensions: list[str]) -> None:
        super().__init__(
            f"{path.name} is not a {framework} file this server can import; it takes "
            f"{', '.join(extensions) or 'no file type'}"
        )


class StaleVersionError(McpError):
    def __init__(self, network: str, expected: str, current: str) -> None:
        super().__init__(
            f"network {network!r} is at version {current}, not {expected}; read what changed "
            f"with compare_versions, then send expected_version_id {current}"
        )


class ResponseTooLargeError(McpError):
    def __init__(self, size: int, cap: int) -> None:
        super().__init__(
            f"the smallest answer to this call is {size} bytes, over the {cap} a response may "
            "hold; name fewer components, fields or groups"
        )


class TooManyValuesError(McpError):
    def __init__(self, rows: int, limit: int, permitted: int) -> None:
        super().__init__(
            f"{rows} values at each of {limit} timesteps is more than one response may "
            f"hold; send limit {permitted} or less, or name fewer components or fields"
        )


class TooManyConstraintRowsError(McpError):
    def __init__(self, name: str, row_count: int, cap: int) -> None:
        super().__init__(
            f"constraint {name!r} holds {row_count} rows, and one read takes at most {cap}; "
            "name them with component_type and component_names, which "
            "get_results_summary lists under top_rows"
        )


class ConstraintHasNoCellsError(McpError):
    def __init__(self, name: str) -> None:
        super().__init__(
            f"constraint {name!r} holds no row for each cell; get_results_summary answers "
            "its one value, slack and dual"
        )


class ConstraintNotFoundError(McpError):
    def __init__(self, name: str, held: Sequence[str]) -> None:
        super().__init__(
            f"this version holds no constraint {name!r}; it holds "
            f"{', '.join(held) or 'no constraint'}"
        )


class ConstraintRowsNotFoundError(McpError):
    def __init__(self, name: str, component_type: str | None, names: Sequence[str] | None) -> None:
        named = f" named {', '.join(names)}" if names else ""
        super().__init__(
            f"constraint {name!r} holds no row of {component_type}{named}; "
            "get_results_summary lists its rows under top_rows"
        )


class LabelNamedTwiceError(McpError):
    def __init__(self, attribute: str, dimension: str) -> None:
        super().__init__(
            f"{attribute!r} names a label of the dimension {dimension!r}, which a coordinate "
            "names too; name the label in one of the two"
        )


class ChartOfResultByLabelError(McpError):
    def __init__(self, expression: str, dimension: str) -> None:
        super().__init__(
            f"the formula {expression!r} reads a result, and the network holds the dimension "
            f"{dimension!r}, so it holds each result once for each label; show_chart takes "
            "no coordinates, so it cannot read one. Read the results of one label with "
            "get_results_summary and read_output_series, which take coordinates"
        )


class NotAnOutputError(McpError):
    def __init__(self, declared: ComponentType, attribute: str) -> None:
        outputs = sorted(
            parameter_type.name
            for parameter_type in declared.parameter_types
            if parameter_type.is_output_field
        )
        super().__init__(
            f"{attribute!r} is not an output of {declared.name}; its outputs are "
            f"{', '.join(outputs) or 'none'}"
        )


class NoRoomForLogError(McpError):
    def __init__(self, run_id: str, cap: int) -> None:
        super().__init__(
            f"the state of run {run_id!r} leaves no room for a log line in the {cap} bytes "
            "a response may hold; read the run with log_limit 0"
        )


class LogAttemptNotFoundError(McpError):
    def __init__(self, run_id: str, job_id: str, attempt: int) -> None:
        super().__init__(
            f"run {run_id!r} holds no log line of attempt {attempt} of job {job_id!r}; send "
            "no log_attempt to read the newest attempt, whose log.attempt names it"
        )


class StorageTooSlowError(McpError):
    def __init__(self, seconds: float) -> None:
        super().__init__(f"the server's storage did not answer in {seconds:g} seconds; call again")


class UncopiedValueError(McpError):
    def __init__(self, attribute: str, reason: str) -> None:
        super().__init__(f"{attribute} cannot be copied, because {reason}")


class UnknownChangeGroupError(McpError):
    def __init__(self, group: str, other_groups: tuple[str, ...]) -> None:
        super().__init__(
            f"{group!r} is not a group of changes; send a component type, or one of "
            f"{', '.join(repr(other) for other in other_groups)}"
        )


class ConstraintToRemoveNotFoundError(McpError):
    def __init__(self, network: str, name: str, held: Sequence[str]) -> None:
        super().__init__(
            f"network {network!r} holds no constraint {name!r} to remove; it holds "
            f"{', '.join(held) or 'no constraint'}"
        )


class ConstraintNamedTwiceError(McpError):
    def __init__(self, name: str) -> None:
        super().__init__(
            f"constraint {name!r} is named more than once; name each constraint one time "
            "across set and remove"
        )


class ComponentNamedTwiceError(McpError):
    def __init__(self, type_name: str, name: str) -> None:
        super().__init__(
            f"{type_name} {name!r} is named more than once; name each component one time"
        )


class NoSeriesToExportError(McpError):
    def __init__(self, network: str, type_name: str, attribute: str) -> None:
        super().__init__(
            f"no {type_name} of network {network!r} holds a series for {attribute}; "
            "summarise_series lists the series it holds"
        )


class UncomparedSeriesValuesError(McpError):
    def __init__(self) -> None:
        super().__init__(
            "the two versions hold different timesteps, so their series values are not "
            "compared; compare two versions of one time axis, or read each with "
            "read_input_series"
        )
