"""The names of the spans a formula query's phases are timed under. Two of the three wrap
code another read reaches as well, so a deployment with a tracer provider opens them
outside a formula query too.

A caller that reads them, such as the benchmark of #3136, matches on these names, so each
one is a contract: renaming it leaves that caller with no timing for the phase.
"""

from __future__ import annotations

GIT_EXTRACTION_SPAN = "datawarehouse.git_extraction"
"""Copying blobs out of a git commit onto the disk. It carries the two attributes below."""

SERIES_VALIDATION_SPAN = "datawarehouse.series_validation"
"""The shape checks over the series a plan reads, before the aggregate runs."""

ANSWER_SQL_SPAN = "datawarehouse.answer_sql"
"""DuckDB answering the compiled aggregate."""

ENTRY_COUNT_ATTRIBUTE = "datawarehouse.entries"
"""How many blobs the extraction copied. Named after the package, as a span is, so a
tracing backend does not read it as another library's count of its own entries."""

BYTE_COUNT_ATTRIBUTE = "datawarehouse.bytes"
"""How many bytes the extraction wrote."""
