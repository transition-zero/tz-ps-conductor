from __future__ import annotations

import json
import logging
from collections.abc import Sequence

from pydantic import JsonValue
from tz_ps_models import StepRecord

logger = logging.getLogger(__name__)


def log_pass_started(row: StepRecord) -> None:
    logger.info("pass %r started%s", row.step_key, _build_item_text(row.item))


def log_pass_ended(row: StepRecord) -> None:
    _log_row_ended("pass", row)


def log_step_ended(row: StepRecord) -> None:
    _log_row_ended("step", row)


def _log_row_ended(kind: str, row: StepRecord) -> None:
    if row.finished_at is None:
        return
    seconds = (row.finished_at - row.started_at).total_seconds()
    item_text = _build_item_text(row.item)
    status = row.status.value
    logger.info(
        "%s %r ended after %.3f seconds%s: %s", kind, row.step_key, seconds, item_text, status
    )


def log_row_reused(kind: str, row: StepRecord) -> None:
    """``kind`` is ``step``, ``pass`` or ``loop``."""
    item_text = _build_item_text(row.item)
    logger.info(
        "%s %r reused the output of the run %s%s",
        kind,
        row.step_key,
        row.reused_from_run_id,
        item_text,
    )


def build_failure_place(failed: Sequence[StepRecord]) -> str:
    """The failed rows of a run lie one inside the other, so the longest key is the step whose
    error failed the run, and the next one with an item is the nearest pass around it."""
    if not failed:
        return ""
    deepest_first = sorted(failed, key=lambda row: len(row.step_key), reverse=True)
    item = next((row.item for row in deepest_first if row.item is not None), None)
    return f" at the step key {deepest_first[0].step_key!r}{_build_item_text(item)}"


def _build_item_text(item: JsonValue) -> str:
    return "" if item is None else f", with the item {json.dumps(item)}"
