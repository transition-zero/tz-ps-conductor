from __future__ import annotations

import logging
import re
from collections.abc import Iterable, Sequence
from datetime import datetime
from enum import StrEnum
from typing import Annotated, NamedTuple

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError

from tz_ps_models.component import ComponentKey
from tz_ps_models.dimensions import DimensionProblem
from tz_ps_models.errors import Inconsistency
from tz_ps_models.types import StorableText, normalise_storable_text
from tz_ps_models.version import VersionId


class ImportStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


class ImportPhase(StrEnum):
    READING = "reading"
    SAVING = "saving"


class ImportFailureReason(StrEnum):
    """Spelled as the problem slugs a refusal at submit uses, so a client matches one word
    whichever side of the job the import was refused on."""

    NETWORK_FILE_UNREADABLE = "network-file-unreadable"
    NETWORK_EXISTS = "network-exists"
    PROJECT_NOT_FOUND = "project-not-found"
    INVALID_NETWORK_VALUES = "invalid-network-values"
    DISPATCH_ERROR = "dispatch-error"
    UNKNOWN = "unknown"


_LOCATION_KEY = "tz_ps_network_file_location"


class NetworkFileWarning(BaseModel):
    """What a file reader could not carry into the network. A reader reports one by logging
    at WARNING or above with ``extra=NetworkFileWarning.build_log_extra(...)``; a record
    logged without it is not reported to the import. ``value_left_out`` marks a value the
    framework refused, which the network holds unset for a person to put right.

    ``message`` follows the rule ``LocatedMessage.message`` follows, because a client
    renders both lists alike: the three fields carry the place, and the message says only
    what is wrong with it, as a sentence of its own."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    message: str
    component_type: str
    name: str | None = None
    attribute: str | None = None
    value_left_out: bool = False

    @property
    def location(self) -> str:
        return build_location(self.component_type, self.name, self.attribute)

    @staticmethod
    def build_log_extra(
        component_type: str,
        name: str | None = None,
        attribute: str | None = None,
        *,
        value_left_out: bool = False,
    ) -> dict[str, object]:
        # One key holding a tuple, because LogRecord refuses an extra called ``name``.
        return {_LOCATION_KEY: (component_type, name, attribute, value_left_out)}

    @classmethod
    def find_in_log_record(cls, record: logging.LogRecord) -> NetworkFileWarning | None:
        located = getattr(record, _LOCATION_KEY, None)
        if located is None:
            return None
        component_type, name, attribute, value_left_out = located
        return cls(
            message=record.getMessage(),
            component_type=component_type,
            name=name,
            attribute=attribute,
            value_left_out=value_left_out,
        )


# Not StorableText: each of these quotes the file, and a refusal would cost the job its
# whole outcome, as it would for ImportOutcome.detail.
_QuotedText = Annotated[str, AfterValidator(normalise_storable_text)]


class LocatedMessage(BaseModel):
    """One message about one place in a network file: a problem that failed the job, or a
    warning that did not. ``type`` is a free slug a client matches on, and says which list
    the message belongs to. ``component_type``, ``name`` and ``attribute`` are each null
    when the file names no such thing.

    The three fields carry the place, so ``message`` must not name the component type, the
    name or the attribute again: a client renders the place and then the message. The
    message reads as a sentence of its own, because a client also renders it alone."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    type: _QuotedText
    component_type: _QuotedText | None = None
    name: _QuotedText | None = None
    attribute: _QuotedText | None = None
    message: _QuotedText

    @property
    def location(self) -> str:
        return build_location(self.component_type, self.name, self.attribute)


def build_location(
    component_type: str | None, name: str | None, attribute: str | None = None
) -> str:
    # An attribute without a name keeps the empty name part, so `Carrier..co2` does not
    # read as a component called `co2`.
    if attribute is not None:
        return ".".join((component_type or "", name or "", attribute))
    parts = (component_type, name)
    return ".".join(part for part in parts if part is not None)


def build_message_text(diagnosis: str, remedy: str) -> str:
    """What is wrong and what to do next, as one text with one full stop between them."""
    # A reason may end in a newline, which would leave the stop on a line of its own.
    said = diagnosis.rstrip()
    stop = "" if said.endswith(".") else "."
    return f"{said}{stop} {remedy}"


def build_sentence(diagnosis: str) -> str:
    """One diagnosis as a sentence of its own. A diagnosis that opens with a value the
    file holds keeps that value as the file wrote it."""
    return diagnosis[:1].upper() + diagnosis[1:]


_REFUSED_ATTRIBUTE = "attribute-refused"
_UNMAPPED_FIELD = "unmapped"
_NO_KIND_FITS = "The value in the file is not one this attribute can hold"
_CORRECT_THE_VALUE = "Correct the value in the file, or leave it out, then import it again."
# Pydantic prefixes a validator's own message, and a message may render a type as the
# Python class it is.
_PYDANTIC_PREFIX = "Value error, "
_PYTHON_CLASS = re.compile(r" \(<class '[^']*'>\)")


def build_refusal_detail(refusal: ValidationError) -> str:
    """The first reason a refusal gives, as a clause a reader joins to a sentence."""
    first = refusal.errors()[0]
    field = ".".join(str(part) for part in first["loc"])
    said = build_diagnosis(str(first["msg"]))
    return f"`{field}` {said}" if field else said


def build_refused_component_problems(
    refused: ValidationError, component_type: str, name: str
) -> tuple[LocatedMessage, ...]:
    """One problem for each attribute the untagged ``ComponentModel`` named, never one
    for each pydantic error. A refusal the model locates at no attribute, which its
    validator over the whole of ``unmapped`` makes, answers one problem located at the
    component alone."""
    reasons_by_attribute: dict[str | None, list[str]] = {}
    for error in refused.errors():
        attribute = _find_refused_attribute(error["loc"])
        reasons_by_attribute.setdefault(attribute, []).append(error["msg"])
    return tuple(
        LocatedMessage(
            type=_REFUSED_ATTRIBUTE,
            component_type=component_type,
            name=name,
            attribute=attribute,
            message=_build_refusal_message(reasons),
        )
        for attribute, reasons in reasons_by_attribute.items()
    )


def _find_refused_attribute(location: tuple[int | str, ...]) -> str | None:
    """A value the framework declares nothing about is located at its own key inside
    ``unmapped``, never at the field that holds them all. Anything past the attribute is
    a union member's own tag."""
    if not location:
        return None
    if location[0] == _UNMAPPED_FIELD:
        return str(location[1]) if len(location) > 1 else None
    return str(location[0])


def _build_refusal_message(reasons: Sequence[str]) -> str:
    # An attribute typed as a union answers one reason for each member, each naming a kind
    # the file never used, so no one of them states a fact about the file.
    diagnosis = build_sentence(build_diagnosis(reasons[0])) if len(reasons) == 1 else _NO_KIND_FITS
    return build_message_text(diagnosis, _CORRECT_THE_VALUE)


def build_diagnosis(reason: str) -> str:
    """One pydantic message as a reader's own words, with the prefix and a Python class
    repr taken off. A reader calls it where a pydantic message enters."""
    return _PYTHON_CLASS.sub("", reason.removeprefix(_PYDANTIC_PREFIX))


_REQUIRED_VALUE = "value-required"
_MISALIGNED_SERIES = "series-misaligned"
_MISSING_COMPONENT = "component-missing"
_STRUCTURED_TIMESTEPS = "structured-timesteps"
_MORE_PROBLEMS = "more-problems"
_INVALID_DIMENSIONS = "dimensions-invalid"

_SERIES_IS_MISALIGNED = "The series is written over rows that are not the network's own timesteps"
_NO_SUCH_COMPONENT = "The file holds this series, but it holds no such component"

_CORRECT_THE_REQUIRED_VALUE = "Correct the value in the file, then import it again."
_ALIGN_THE_SERIES = (
    "Write the series over the file's own timesteps, or leave it out, then import the file again."
)
_ADD_THE_COMPONENT = "Add the component to the file, or take the series out, then import it again."
_FLATTEN_THE_TIME_AXIS = (
    "Write the file's time axis as one flat list of timesteps, then import it again."
)
_CORRECT_THE_LABELS = "Correct the labels in the file, then import it again."
_CORRECT_THESE_FIRST = (
    "Correct the problems listed here, then import the file again to see the rest."
)

MAX_KEPT_PROBLEMS = 100


class WordsBeyondTheCap(NamedTuple):
    """What a job says about the problems its capped list left out. The accumulator holds
    neither word of its own: a count worded for an import reaches an exporting user, who
    has no file to import."""

    holder: str
    """What holds the problems, as the subject of a sentence: ``the file``."""

    remedy: str
    """What to do next, as a sentence of its own."""


IMPORT_WORDS_BEYOND_THE_CAP = WordsBeyondTheCap("the file", _CORRECT_THESE_FIRST)


def build_required_value_problems(
    refused: Iterable[Inconsistency],
) -> tuple[LocatedMessage, ...]:
    """One problem for each value the component cannot be built without."""
    return tuple(
        LocatedMessage(
            type=_REQUIRED_VALUE,
            component_type=problem.component_type,
            name=problem.name,
            attribute=problem.attribute,
            message=build_message_text(
                build_sentence(problem.message), _CORRECT_THE_REQUIRED_VALUE
            ),
        )
        for problem in refused
    )


def build_misaligned_series_problem(component_type: str, attribute: str) -> LocatedMessage:
    """A series whose rows do not match the file's timesteps. It names no component,
    because one frame holds the series of every component of its type."""
    return LocatedMessage(
        type=_MISALIGNED_SERIES,
        component_type=component_type,
        attribute=attribute,
        message=build_message_text(_SERIES_IS_MISALIGNED, _ALIGN_THE_SERIES),
    )


def build_missing_component_problem(key: ComponentKey, attribute: str) -> LocatedMessage:
    """A series the file holds for a component it does not hold."""
    return LocatedMessage(
        type=_MISSING_COMPONENT,
        component_type=key.component_type,
        name=key.name,
        attribute=attribute,
        message=build_message_text(_NO_SUCH_COMPONENT, _ADD_THE_COMPONENT),
    )


def build_structured_timesteps_problem(
    diagnosis: str, remedy: str = _FLATTEN_THE_TIME_AXIS
) -> LocatedMessage:
    """A time axis whose label is itself several labels. It names no place in the file,
    because the axis belongs to the whole network. A framework that knows what the extra
    level is passes a ``remedy`` that names it."""
    return LocatedMessage(
        type=_STRUCTURED_TIMESTEPS,
        message=build_message_text(build_sentence(diagnosis), remedy),
    )


def build_dimension_problems(
    refused: Iterable[DimensionProblem], remedy: str = _CORRECT_THE_LABELS
) -> tuple[LocatedMessage, ...]:
    """One problem for each rule the file's dimensions break. Each names no place in the
    file, because a dimension belongs to the whole network. A framework that has its own
    word for a label passes a ``remedy`` that uses it."""
    return tuple(
        LocatedMessage(
            type=_INVALID_DIMENSIONS,
            message=build_message_text(build_sentence(problem.message), remedy),
        )
        for problem in refused
    )


class KeptProblems:
    """The problems one pass or one whole job found: the first ``max_kept``, and then one
    item, worded by the caller, saying how many more there are.

    Each pass keeps its own problems in one of these and answers it, so a file of a
    million refused rows holds ``max_kept`` problems for the pass, ``max_kept`` for the
    step that took them in, and a count of the rest.
    """

    def __init__(
        self, words_beyond_the_cap: WordsBeyondTheCap, max_kept: int = MAX_KEPT_PROBLEMS
    ) -> None:
        self._kept: list[LocatedMessage] = []
        self._beyond_the_cap = 0
        self._words = words_beyond_the_cap
        self._max_kept = max_kept

    def add(self, problems: Iterable[LocatedMessage]) -> None:
        for problem in problems:
            if len(self._kept) < self._max_kept:
                self._kept.append(problem)
            else:
                self._beyond_the_cap += 1

    def add_kept(self, found: KeptProblems) -> None:
        """Take in what one pass kept, and the count it dropped under its own cap."""
        self.add(found._kept)
        self._beyond_the_cap += found._beyond_the_cap

    def add_first(self, problem: LocatedMessage) -> None:
        """Keep one problem ahead of the others and under the cap, because it explains
        them: a full list gives up its last kept problem to make the room."""
        if len(self._kept) >= self._max_kept:
            self._kept.pop()
            self._beyond_the_cap += 1
        self._kept.insert(0, problem)

    def list_problems(self) -> list[LocatedMessage]:
        if not self._beyond_the_cap:
            return list(self._kept)
        return [*self._kept, self._build_count_beyond_the_cap()]

    def _build_count_beyond_the_cap(self) -> LocatedMessage:
        count = self._beyond_the_cap
        return LocatedMessage(
            type=_MORE_PROBLEMS,
            message=build_message_text(
                build_sentence(
                    f"{self._words.holder} holds {count} more "
                    f"problem{'' if count == 1 else 's'} than this list shows"
                ),
                self._words.remedy,
            ),
        )


class PassOutcome(NamedTuple):
    """What one pass of a read answers: the problems it kept, and the fault that stopped
    it part way. The caller takes in the problems, and then raises that fault. A raise
    from inside the pass loses the problems the pass had already found."""

    kept: KeptProblems
    stopped_by: Exception | None = None


class ImportOutcome(BaseModel):
    """``load_failure_reason`` holds a ``tz_ps_ports.LoadFailureReason`` value, as text
    because that vocabulary sits above this package. ``dropped_warnings`` counts the
    warnings the import logged but did not keep in ``warnings``."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    version_id: VersionId | None = None
    failure_reason: ImportFailureReason | None = None
    # Not StorableText: a refused detail, which can quote the file, would lose the outcome.
    detail: Annotated[str, AfterValidator(normalise_storable_text)] | None = None
    load_failure_reason: str | None = None
    problems: tuple[LocatedMessage, ...] = ()
    warnings: tuple[NetworkFileWarning, ...] = ()
    dropped_warnings: int = Field(default=0, ge=0)

    @classmethod
    def build_success(
        cls,
        version_id: VersionId,
        *,
        warnings: tuple[NetworkFileWarning, ...] = (),
        dropped_warnings: int = 0,
    ) -> ImportOutcome:
        return cls(version_id=version_id, warnings=warnings, dropped_warnings=dropped_warnings)

    @classmethod
    def build_failure(
        cls,
        failure_reason: ImportFailureReason,
        detail: str,
        *,
        load_failure_reason: str | None = None,
        problems: tuple[LocatedMessage, ...] = (),
        warnings: tuple[NetworkFileWarning, ...] = (),
        dropped_warnings: int = 0,
    ) -> ImportOutcome:
        return cls(
            failure_reason=failure_reason,
            detail=detail,
            load_failure_reason=load_failure_reason,
            problems=problems,
            warnings=warnings,
            dropped_warnings=dropped_warnings,
        )

    @property
    def status(self) -> ImportStatus:
        return ImportStatus.FAILED if self.failure_reason is not None else ImportStatus.SUCCEEDED


class ImportRequest(BaseModel):
    """``file_name`` is the name the file was uploaded under, which only titles the
    version; ``staged_file`` is the name it waits under in the import staging directory."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    project: StorableText
    name: StorableText
    framework: StorableText
    format: StorableText
    file_name: StorableText
    staged_file: StorableText
    title: StorableText | None = None
    description: StorableText | None = None
    network_description: StorableText | None = None


class NetworkImport(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    import_id: str
    request: ImportRequest
    status: ImportStatus
    created_at: datetime
    phase: ImportPhase | None = None
    workflow_id: str | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    outcome: ImportOutcome | None = None
