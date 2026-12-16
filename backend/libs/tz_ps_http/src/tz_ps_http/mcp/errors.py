from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from tz_ps_models import ComponentType


class McpError(Exception):
    """Every refusal a tool answers as a tool error, with this message, rather than as a
    protocol error."""


class TimeAxisError(McpError): ...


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
        self.size = size
        self.cap = cap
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
            f"{group!r} is not a group of changes; send a component type, or "
            f"{' or '.join(repr(other) for other in other_groups)}"
        )


class UnreadableFormError(McpError):
    def __init__(self, workflow: str, reason: str) -> None:
        super().__init__(
            f"the stored code of workflow {workflow!r} does not read back into a form, so "
            f"no node of it can be read: {reason}"
        )


class NodeNotInWorkflowError(McpError):
    def __init__(self, workflow: str, node: str) -> None:
        super().__init__(f"workflow {workflow!r} holds no node {node!r}")


class NodeTooLargeError(McpError):
    def __init__(self, node: str, size: int, cap: int, version_id: str) -> None:
        super().__init__(
            f"the node {node!r} alone is {size} bytes, over the {cap} a response may hold; "
            f"raise mcp.max_response_bytes, then send version_id {version_id!r} to read the "
            "same version"
        )


class NodesTooLargeError(McpError):
    def __init__(self, size: int, cap: int, version_id: str) -> None:
        super().__init__(
            f"the nodes named are {size} bytes together, over the {cap} a response may hold; "
            f"name fewer nodes, and send version_id {version_id!r} to read the same version"
        )


class WorkflowAnswerTooLargeError(McpError):
    def __init__(self, workflow: str, size: int, cap: int) -> None:
        super().__init__(
            f"the smallest answer for workflow {workflow!r} is {size} bytes, over the {cap} a "
            "response may hold; raise mcp.max_response_bytes"
        )


class VersionTooLargeError(McpError):
    def __init__(self, workflow: str, size: int, cap: int) -> None:
        super().__init__(
            f"the smallest page of versions of workflow {workflow!r} is {size} bytes, over the "
            f"{cap} a response may hold; raise mcp.max_response_bytes"
        )


class CheckTooLargeError(McpError):
    def __init__(self, size: int, cap: int) -> None:
        super().__init__(
            f"the smallest answer to this check is {size} bytes, over the {cap} a response may "
            "hold; check a smaller form, or raise mcp.max_response_bytes"
        )


class WriteAnswerTooLargeError(McpError):
    def __init__(self, workflow: str, size: int, cap: int) -> None:
        super().__init__(
            f"the smallest answer to a write of workflow {workflow!r} is {size} bytes, over the "
            f"{cap} a response may hold; raise mcp.max_response_bytes; nothing was saved"
        )


class StaleWorkflowVersionError(McpError):
    def __init__(
        self, workflow: str, expected: str, current: str, argument: str = "expected_version_id"
    ) -> None:
        super().__init__(
            f"workflow {workflow!r} is at version {current}, not {expected}; read it with "
            f"get_workflow, then send {argument} {current}"
        )


class FormNamesAnotherWorkflowError(McpError):
    def __init__(self, workflow: str, named: str) -> None:
        super().__init__(
            f"the form names workflow {named!r}, not {workflow!r}; send the form with name "
            f"{workflow!r}, or rename the workflow with rename_workflow"
        )


class CurrentVersionRestoreError(McpError):
    def __init__(self, workflow: str, version_id: str) -> None:
        super().__init__(
            f"version {version_id} is already the current version of {workflow!r}; nothing "
            "to restore"
        )


class RenameToOwnNameError(McpError):
    def __init__(self, workflow: str) -> None:
        super().__init__(f"the workflow is already named {workflow!r}")


class UnguardedCurrentCopyError(McpError):
    def __init__(self) -> None:
        super().__init__(
            "copy_workflow of the current version requires expected_version_id (the "
            "version_id you last read); leave version_id unset to copy the current version"
        )


class CopyVersionsDisagreeError(McpError):
    def __init__(self, version_id: str, expected: str) -> None:
        super().__init__(
            f"the copy takes version {version_id} and expected_version_id is {expected}; with "
            "version_id, leave expected_version_id out or send the same id"
        )


class WorkflowRefusedError(McpError):
    def __init__(
        self, location: str, detail: str, step_id: str | None, parameter: str | None
    ) -> None:
        if step_id is None:
            place = location
        elif parameter is None:
            place = f"step {step_id!r}"
        else:
            place = f"step {step_id!r}, parameter {parameter!r}"
        super().__init__(f"the workflow would be refused at {place}: {detail}; nothing was saved")


class WorkflowEditRefusedError(McpError):
    def __init__(self, detail: str) -> None:
        super().__init__(f"{detail}; nothing was saved")


class IdempotencyKeyOfAnotherVersionError(McpError):
    def __init__(self, idempotency_key: str, run_id: str, started: str, asked: str) -> None:
        super().__init__(
            f"idempotency key {idempotency_key!r} started run {run_id!r} of version {started}; "
            f"send version_id {started} to answer that run, or a new key to start version {asked}"
        )


class WorkflowEngineNotInstalledError(McpError):
    """The message is the ``workflow_runs`` capability's ``detail``."""


class NoRoomForNodesError(McpError):
    def __init__(self, run_id: str, cap: int) -> None:
        super().__init__(
            f"the state of workflow run {run_id!r} leaves no room for a node in the {cap} bytes "
            "a response may hold; read the run without with_nodes, or raise "
            "mcp.max_response_bytes"
        )


class StepOutputTooLargeError(McpError):
    def __init__(self, step_key: str, size: int, cap: int) -> None:
        super().__init__(
            f"the output of step {step_key!r} is {size} bytes without its tables, over the "
            f"{cap} a response may hold; raise mcp.max_response_bytes"
        )
