from __future__ import annotations

from collections.abc import Mapping

from tz_ps_datawarehouse.warehouse import MAX_STORED_ANSWERS_FOR_A_VERSION


def build_kept_answers(held: Mapping[str, str], answers: Mapping[str, str]) -> dict[str, str]:
    """What a version holds once ``answers`` are written over ``held``, newest last and no
    more than ``MAX_STORED_ANSWERS_FOR_A_VERSION`` of them.

    A backend that keeps its answers in one stored mapping takes the order of that mapping
    as the order they were written in.
    """
    kept = {digest: text for digest, text in held.items() if digest not in answers}
    kept.update(answers)
    return dict(list(kept.items())[-MAX_STORED_ANSWERS_FOR_A_VERSION:])
