from __future__ import annotations

from collections.abc import Iterable

from tz_ps_models import ComponentType


def list_section_problems(component_types: Iterable[ComponentType]) -> list[str]:
    declared = list(component_types)
    ranks_by_slug: dict[str, set[int]] = {}
    for component_type in declared:
        section = component_type.display.section
        ranks_by_slug.setdefault(section.slug.value, set()).add(section.rank)
    problems = [
        f"section {slug!r} carries ranks {sorted(ranks)}"
        for slug, ranks in ranks_by_slug.items()
        if len(ranks) > 1
    ]
    by_token = {component_type.url_token: component_type for component_type in declared}
    for component_type in declared:
        parent_token = component_type.display.parent
        if parent_token is None:
            continue
        parent = by_token.get(parent_token)
        if parent is None:
            problems.append(
                f"{component_type.url_token!r} is listed under {parent_token!r}, "
                "which no type declares"
            )
            continue
        slug = component_type.display.section.slug.value
        parent_slug = parent.display.section.slug.value
        if slug != parent_slug:
            problems.append(
                f"{component_type.url_token!r} is in {slug!r} but its parent "
                f"{parent_token!r} is in {parent_slug!r}"
            )
    return problems
