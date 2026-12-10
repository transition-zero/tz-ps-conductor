from __future__ import annotations

import csv
import re
from collections.abc import Sequence
from typing import IO

_SNIFFED_CHARACTERS = 4096

MOST_SNIFFED_CHARACTERS = 16 * 1024 * 1024
"""Where the sniff stops reading one record, so a quote that is never closed does not read
the whole file into memory. The whole file's read then refuses it."""

_PREFERRED_DELIMITERS = ",\t|;"

NUMBER = r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?"
"""As ``NUMBER`` in ``frontend/src/lib/csv.ts``, which ``readValue`` reads a cell by."""

DECIMAL_COMMA = r"[+-]?(\d+,?\d*|,\d+)([eE][+-]?\d+)?"

_GUARDED = re.compile(r"^'+[=+\-@\t\r\n]")
"""As ``GUARDED`` in ``frontend/src/lib/formula-guard.ts``."""


def find_delimiter(records: Sequence[str]) -> str:
    """Sniffed from the first complete records: a delimiter fits when it splits each into
    the same number of cells, two or more. As ``set_timesteps`` reads a timestep file, a
    semicolon wins over a comma that also fits only when a cell reads as a number on it.
    Cells are counted outside quotes, so no delimiter's probe reads a long record as one
    cell."""
    filled = [record for record in records if record.strip()]
    fitting = [delimiter for delimiter in _PREFERRED_DELIMITERS if _is_even_on(filled, delimiter)]
    if "," in fitting and ";" in fitting and _holds_a_semicolon_number(filled):
        return ";"
    return fitting[0] if fitting else ","


def read_sample_records(stream: IO[str]) -> list[str]:
    """The header record, then records that are not blank, until there are two and they
    hold ``_SNIFFED_CHARACTERS``. A record runs on while it holds an odd number of quotes,
    and is read a piece at a time: one that reaches ``MOST_SNIFFED_CHARACTERS`` ends the
    sample unread, or refuses the file when it is the header."""
    records: list[str] = []
    filled = 0
    held = 0
    pieces: list[str] = []
    record_length = 0
    quotes = 0
    while piece := stream.readline(MOST_SNIFFED_CHARACTERS - record_length):
        pieces.append(piece)
        record_length += len(piece)
        quotes += piece.count('"')
        if record_length >= MOST_SNIFFED_CHARACTERS:
            if not records:
                raise csv.Error(f"its header row runs past {MOST_SNIFFED_CHARACTERS} characters")
            pieces = []
            break
        if quotes % 2 and piece.endswith("\n"):
            continue
        record = "".join(pieces).rstrip("\r\n")
        pieces, record_length, quotes = [], 0, 0
        if records and not record.strip():
            continue
        records.append(record)
        filled += 1
        held += len(record)
        if filled >= 2 and held >= _SNIFFED_CHARACTERS:
            break
    if pieces:
        records.append("".join(pieces))
    return records


def _is_even_on(records: Sequence[str], delimiter: str) -> bool:
    widths = {_calculate_cell_count(record, delimiter) for record in records}
    return len(widths) == 1 and widths.pop() >= 2


def _calculate_cell_count(record: str, delimiter: str) -> int:
    """Every other piece between quotes lies outside them, a doubled quote included."""
    return 1 + sum(piece.count(delimiter) for piece in record.split('"')[::2])


def _holds_a_semicolon_number(records: Sequence[str]) -> bool:
    return any(
        re.fullmatch(NUMBER, cell.strip()) or re.fullmatch(DECIMAL_COMMA, cell.strip())
        for record in records
        for cell in record.split(";")
    )


def normalise_guarded(text: str) -> str:
    return text[1:] if _GUARDED.match(text) else text
