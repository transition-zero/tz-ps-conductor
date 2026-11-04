"""Hand-written value types shared by the generated component models."""

import re
from enum import StrEnum
from typing import Annotated, Literal, TypeAlias

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator

from tz_ps_models.errors import InvalidAttachmentNameError, NulCharacterError

ExtendedFloat: TypeAlias = float | Literal["Infinity", "-Infinity", "NaN"]
"""A numeric field that can also carry an unbounded or unset sentinel.

A plain number is a concrete value; the strings "Infinity" / "-Infinity"
express an unbounded upper/lower limit, and "NaN" expresses "unset".
Mirrors the ``ExtendedFloat`` schema in ``contracts/openapi/core-api.yaml``.
"""

_CHARACTERS_A_PATH_SEGMENT_CANNOT_CARRY = frozenset("/?#")

_RELATIVE_PATH_NAMES = frozenset((".", ".."))

_DELETE_CHARACTER = "\x7f"

NUL_CHARACTER = "\x00"

REPLACEMENT_CHARACTER = "\ufffd"


def validate_storable_text(text: str) -> str:
    """PostgreSQL cannot store the NUL character, so no backend stores it."""
    if NUL_CHARACTER in text:
        raise NulCharacterError(f"{text!r} holds the NUL character, which no text may hold")
    return text


def normalise_storable_text(text: str) -> str:
    return text.replace(NUL_CHARACTER, REPLACEMENT_CHARACTER)


StorableText = Annotated[str, AfterValidator(validate_storable_text)]


def validate_addressable_name(name: str) -> str:
    """Return ``name`` if a URL path segment can carry it, else raise ValueError.

    Applied by the two models a path names, ProjectModel and NetworkModel, and by
    nothing else: a component name never reaches a path, and refusing one would refuse
    an imported network that holds it.
    """
    _validate_name_characters(name)
    if name in _RELATIVE_PATH_NAMES:
        raise ValueError(f"name {name!r} reads as a relative path rather than as a name")
    return name


_ATTACHMENT_NAME_SEGMENT = re.compile(r"[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?")


def validate_attachment_name(name: str) -> str:
    """Lower-case segments separated by ``/``. Each becomes a directory or file name in
    storage, so a segment holds no other character and starts and ends with a letter or
    digit, which refuses ``.``, ``..`` and a name such as ``.git``."""
    if not all(_ATTACHMENT_NAME_SEGMENT.fullmatch(segment) for segment in name.split("/")):
        raise InvalidAttachmentNameError(
            f"attachment name {name!r} must be segments of a-z, 0-9, '.', '_' and '-', "
            "separated by '/', each starting and ending with a-z or 0-9"
        )
    return name


def _validate_name_characters(name: str) -> None:
    found = _CHARACTERS_A_PATH_SEGMENT_CANNOT_CARRY.intersection(name)
    if found:
        raise ValueError(f"name {name!r} may not contain {' '.join(sorted(found))}")
    # A carriage return or newline in a name reaches the Location header verbatim, and
    # h11 refuses to write it - so the write commits and the response still fails.
    if any(character < " " or character == _DELETE_CHARACTER for character in name):
        raise ValueError(f"name {name!r} may not contain a control character")


class NamedModel(BaseModel):
    """Base class for all models which have a name.

    Validates the name and rejects empty names, whitespace only or names
    with leading or trailing whitespace.
    """

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    name: str = Field(description="The name of the model object")

    @property
    def normalised_name(self) -> str:
        """Returns a normalised name of the component"""
        return self.normalise_name(self.name)

    @field_validator("name")
    @classmethod
    def _validate_name(cls, name: str) -> str:
        if name == "" or name.strip() != name:
            if name.strip() == "":
                raise ValueError("name must be non-empty")
            raise ValueError(f"name {name!r} has leading/trailing whitespace")
        return validate_storable_text(name)

    @classmethod
    def normalise_name(cls, name: str, label: str = "name") -> str:
        """
        Tidy a model name (strip surrounding whitespace and lowercase).
        :param name: raw name
        :return: tidy name
        """
        normalised_name = name.strip().lower()
        if normalised_name == "":
            raise ValueError(f"Invalid {label} '{name}' - must not be empty")
        return normalised_name


class NetworkStatus(StrEnum):
    NOT_RUN = "not_run"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    INVALID = "invalid"
    INFEASIBLE = "infeasible"
