import re

from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'
_SERIES = r'the (?P<attribute>\w+) series of (?P<component_type>\w+) "(?P<component>[^"]+)"'
_VERSION = (
    r"the version noted|the current version|the version the run saved|"
    r"a version the network does not hold"
)
_FIELD = re.compile(r"(?P<field>\w+) from (?P<before>\S+) to (?P<after>\S+)")


def _parse_fields(text: str) -> list[tuple[str, str, str]]:
    parsed = []
    for clause in text.split(" and in "):
        match = _FIELD.fullmatch(clause)
        if match is None:
            raise ValueError(f"{clause!r} is not a field changed from one value to another")
        parsed.append((match["field"], match["before"], match["after"]))
    return parsed


@when("the modeller notes the network's current version")
def _note_version(dsl: Dsl) -> None:
    dsl.network.note_version()


@when(
    parsers.re(
        rf"the modeller changes {_COMPONENT} to an? (?P<attribute>\w+) of (?P<value>[\d.]+)"
        r"(?: and no (?P<cleared>\w+))?"
    )
)
def _change_component(
    dsl: Dsl, component_type: str, name: str, attribute: str, value: str, cleared: str | None
) -> None:
    dsl.component.change(component_type, name, {attribute: float(value)}, cleared)


@when(parsers.re(rf"the modeller removes {_COMPONENT}"))
def _remove_component(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.component.remove(component_type, name)


@when(parsers.re(rf'the modeller adds {_COMPONENT} on bus "(?P<bus>[^"]+)"'))
def _add_component(dsl: Dsl, component_type: str, name: str, bus: str) -> None:
    dsl.component.add(component_type, name, bus)


@when(
    parsers.re(
        rf"the modeller compares (?P<from_version>{_VERSION}) with (?P<to_version>{_VERSION})"
    )
)
def _compare(dsl: Dsl, from_version: str, to_version: str) -> None:
    dsl.network.compare(from_version, to_version)


@when("the modeller saves the version before the network's last change again")
def _save_previous_version_again(dsl: Dsl) -> None:
    dsl.network.save_previous_version_again()


@then(parsers.re(rf"the comparison shows {_COMPONENT} (?P<change>added|removed)"))
def _confirm_component_compared(dsl: Dsl, component_type: str, name: str, change: str) -> None:
    dsl.network.confirm_component_compared(component_type, name, change)


@then(parsers.re(rf"the comparison shows {_COMPONENT} changed in (?P<fields>.+)"))
def _confirm_component_changed(dsl: Dsl, component_type: str, name: str, fields: str) -> None:
    dsl.network.confirm_component_changed(
        component_type,
        name,
        _parse_fields(fields),
    )


@then(
    parsers.re(
        r"the comparison counts (?P<added>\d+) added, (?P<removed>\d+) removed and "
        r"(?P<changed>\d+) changed"
    ),
    converters={"added": int, "removed": int, "changed": int},
)
def _confirm_counts(dsl: Dsl, added: int, removed: int, changed: int) -> None:
    dsl.network.confirm_comparison_counts(added, removed, changed)


@then(
    parsers.re(
        rf"the comparison shows {_SERIES} (?P<change>added|removed) with (?P<length>\d+) values"
    ),
    converters={"length": int},
)
def _confirm_series_compared(
    dsl: Dsl, attribute: str, component_type: str, component: str, change: str, length: int
) -> None:
    dsl.network.confirm_series_compared(component_type, component, attribute, change, length)


@then(
    parsers.re(
        rf"the comparison shows {_SERIES} changed from (?P<before>\d+) to (?P<after>\d+) values"
    ),
    converters={"before": int, "after": int},
)
def _confirm_series_changed(
    dsl: Dsl, attribute: str, component_type: str, component: str, before: int, after: int
) -> None:
    dsl.network.confirm_series_changed(component_type, component, attribute, before, after)


@then(
    parsers.re(
        r"the comparison shows the snapshots changed from (?P<before>\d+), "
        r'"(?P<first_before>[^"]*)" to "(?P<last_before>[^"]*)", to (?P<after>\d+), '
        r'"(?P<first_after>[^"]*)" to '
        r'"(?P<last_after>[^"]*)"'
    ),
    converters={"before": int, "after": int},
)
def _confirm_timesteps_compared(
    dsl: Dsl,
    before: int,
    first_before: str,
    last_before: str,
    after: int,
    first_after: str,
    last_after: str,
) -> None:
    dsl.network.confirm_timesteps_compared(
        (before, first_before, last_before), (after, first_after, last_after)
    )


@then(
    parsers.re(
        r'the comparison shows the description changed from "(?P<before>[^"]*)" to '
        r'"(?P<after>[^"]*)"'
    )
)
def _confirm_description_compared(dsl: Dsl, before: str, after: str) -> None:
    dsl.network.confirm_description_compared(before, after)


@then("the comparison shows no difference")
def _confirm_no_difference(dsl: Dsl) -> None:
    dsl.network.confirm_no_difference()


@then(
    parsers.re(r"the (?:comparison|restore) is refused because the network holds no such version")
)
def _confirm_refused_as_missing_version(dsl: Dsl) -> None:
    dsl.network.confirm_refused_as_missing_version()
