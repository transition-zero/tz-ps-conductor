import re

from pytest_bdd import given, parsers, then, when

from tests.acceptance.drivers.interfaces import Weighting
from tests.acceptance.dsl.root import Dsl

_EACH = " at each snapshot"
_ORDINAL = re.compile(r"(\d+)(?:st|nd|rd|th)")
_WEIGHTING_NAME = r'"?(?P<name>[\w ]+?)"?'


def _parse_values(text: str) -> Weighting:
    if text.endswith(_EACH):
        return float(text.removesuffix(_EACH))
    return [float(value) for value in text.split(", ")]


def _parse_positions(text: str) -> list[int]:
    return [int(position) for position in _ORDINAL.findall(text)]


@given(
    parsers.re(
        r"a project with a (?P<framework>\w+) network over (?P<snapshots>\d+) "
        r"(?:(?P<spacing>[\w-]+) )?snapshots"
    ),
    converters={"snapshots": int},
)
def _has_network(dsl: Dsl, framework: str, snapshots: int, spacing: str | None) -> None:
    dsl.project.has_network(framework, snapshots, spacing)


@given(parsers.re(r'a project with the (?:\w+ )?"(?P<template>[^"]+)" network'))
def _has_network_from_template(dsl: Dsl, template: str) -> None:
    dsl.project.has_network_from_template(template)


@given(parsers.re(r"an? (?P<kind>.+) warehouse holding a network saved before snapshot weightings"))
def _has_warehouse_from_before(dsl: Dsl, kind: str) -> None:
    dsl.project.has_warehouse_from_before(kind)


@given(parsers.re(r'the network\'s (?P<component_type>\w+) "(?P<component>[^"]+)" holds a series'))
def _has_series(dsl: Dsl, component_type: str, component: str) -> None:
    dsl.network.has_series(component, component_type=component_type)


@given(parsers.re(r"the modeller has set every snapshot weighting to (?P<value>\S+)"))
def _has_all_weightings(dsl: Dsl, value: str) -> None:
    dsl.network.has_all_weightings(float(value))


@given(parsers.re(rf"the modeller has set the {_WEIGHTING_NAME} weighting to (?P<values>.+)"))
def _has_weighting(dsl: Dsl, name: str, values: str) -> None:
    dsl.network.has_weighting(name, _parse_values(values))


@given("the modeller has read the network")
def _has_read(dsl: Dsl) -> None:
    dsl.network.has_read()


@given("another modeller has since changed the network's description")
def _has_description_changed_by_another(dsl: Dsl) -> None:
    dsl.network.has_description_changed_by_another()


@when("the modeller reads the network")
def _read(dsl: Dsl) -> None:
    dsl.network.read()


@when(parsers.re(r"the modeller sets every snapshot weighting to (?P<value>\S+)"))
def _set_all_weightings(dsl: Dsl, value: str) -> None:
    dsl.network.set_all_weightings(float(value))


@when(
    parsers.re(
        r"the modeller sets every snapshot weighting to (?P<value>\S+) on the network object"
    )
)
def _set_all_weightings_unsaved(dsl: Dsl, value: str) -> None:
    dsl.network.set_all_weightings(float(value), unsaved=True)


@when(parsers.re(rf"the modeller sets the {_WEIGHTING_NAME} weighting to (?P<values>.+)"))
def _set_weighting(dsl: Dsl, name: str, values: str) -> None:
    dsl.network.set_weighting(name, _parse_values(values))


@when(parsers.re(r"the modeller slices the time axis to keep the (?P<keep>.+) snapshots?"))
def _slice(dsl: Dsl, keep: str) -> None:
    dsl.network.slice(_parse_positions(keep))


@when(
    parsers.re(
        r"the modeller replaces the time axis with (?P<snapshots>\d+) (?P<spacing>[\w-]+) "
        r"snapshots(?:, each weighted (?P<weighting>\S+))?"
    ),
    converters={"snapshots": int},
)
def _replace_time_axis(dsl: Dsl, snapshots: int, spacing: str, weighting: str | None) -> None:
    dsl.network.replace_time_axis(
        snapshots, spacing, None if weighting is None else float(weighting)
    )


@when("the modeller compares the network's last two versions")
def _compare_last_two_versions(dsl: Dsl) -> None:
    dsl.network.compare_last_two_versions()


@when("the modeller restores the version before")
def _restore_previous_version(dsl: Dsl) -> None:
    dsl.network.restore_previous_version()


@when("the modeller copies the network")
def _copy(dsl: Dsl) -> None:
    dsl.network.copy()


@when("the modeller saves the network")
def _save(dsl: Dsl) -> None:
    dsl.network.save()


@then(parsers.re(r"every snapshot weighting of the network is (?P<value>\S+) at each snapshot"))
def _confirm_all_weightings(dsl: Dsl, value: str) -> None:
    dsl.network.confirm_all_weightings(float(value))


@then(parsers.re(r"every snapshot weighting of the copy is (?P<value>\S+) at each snapshot"))
def _confirm_copy_weightings(dsl: Dsl, value: str) -> None:
    dsl.network.confirm_copy_weightings(float(value))


@then(parsers.re(rf"the {_WEIGHTING_NAME} weighting of the network is (?P<values>.+)"))
def _confirm_weighting(dsl: Dsl, name: str, values: str) -> None:
    dsl.network.confirm_weighting(name, _parse_values(values))


@then(parsers.re(r'the (?P<component_type>\w+) "(?P<component>[^"]+)" holds the same series'))
def _confirm_series_unchanged(dsl: Dsl, component_type: str, component: str) -> None:
    dsl.network.confirm_series_unchanged(component, component_type)


@then("the network holds the same series as before")
def _confirm_every_series_unchanged(dsl: Dsl) -> None:
    dsl.network.confirm_series_unchanged()


@then("the network has a new version")
def _confirm_new_version(dsl: Dsl) -> None:
    dsl.network.confirm_new_version()


@then("the network has no new version")
def _confirm_no_new_version(dsl: Dsl) -> None:
    dsl.network.confirm_no_new_version()


@then(parsers.re(r"the version before weighs each snapshot (?P<value>\S+)"))
def _confirm_previous_version_weightings(dsl: Dsl, value: str) -> None:
    dsl.network.confirm_previous_version_weightings(float(value))


@then(
    parsers.re(
        r"the comparison shows the (?P<weighting>\w+) weighting changed from "
        r"(?P<before>.+ snapshots) to (?P<after>.+ snapshots)"
    )
)
def _confirm_comparison_changed(dsl: Dsl, weighting: str, before: str, after: str) -> None:
    dsl.network.confirm_comparison_changed(weighting, before, after)


@then(parsers.re(r"the comparison shows no change to the (?P<weightings>.+) weighting"))
def _confirm_comparison_unchanged(dsl: Dsl, weightings: str) -> None:
    dsl.network.confirm_comparison_unchanged(weightings.split(" or "))


@then("the comparison shows no change to any snapshot weighting")
def _confirm_comparison_unchanged_for_any(dsl: Dsl) -> None:
    dsl.network.confirm_comparison_unchanged()


@then(parsers.re(r"the change is refused because (?P<reason>.+)"))
def _confirm_refused(dsl: Dsl, reason: str) -> None:
    dsl.network.confirm_refused(reason)


@then("the change is not refused")
def _confirm_not_refused(dsl: Dsl) -> None:
    dsl.network.confirm_not_refused()


@then("the slice is saved")
def _confirm_slice_saved(dsl: Dsl) -> None:
    dsl.network.confirm_slice_saved()


@then(parsers.re(r"the slice warns that (?P<text>.+)"))
def _confirm_slice_warned(dsl: Dsl, text: str) -> None:
    dsl.network.confirm_slice_warned(text)
