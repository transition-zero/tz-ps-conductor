from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

VERSION = (
    r"(?P<version>the network's current version|the version before its last change|"
    r"a version the network does not hold|the version noted)"
)


@given(
    parsers.re(
        r'the network\'s (?P<component_type>\w+) "(?P<name>[^"]+)" holds an? (?P<first>\w+) '
        r"series(?: and an? (?P<second>\w+) series)?(?P<gaps> with an infinity and a gap)?"
    )
)
def _has_series(
    dsl: Dsl,
    component_type: str,
    name: str,
    first: str,
    second: str | None,
    gaps: str | None,
) -> None:
    attributes = [first] if second is None else [first, second]
    dsl.series.has_series(component_type, name, attributes, gaps=gaps is not None)


@when(
    parsers.re(
        r"the modeller reads the network's series(?: of (?P<narrowing>.+?))?"
        rf"(?: at {VERSION})?(?: over the (?P<window>.+))?"
    )
)
def _read(dsl: Dsl, narrowing: str | None, version: str | None, window: str | None) -> None:
    dsl.series.read(narrowing, version, window)


@when(parsers.re(r'the modeller reads the series of network "(?P<network>[^"]+)"'))
def _read_network(dsl: Dsl, network: str) -> None:
    dsl.series.read(network=network)


@then(parsers.re(r"the read holds every series as set, over (?P<window>every snapshot|the .+)"))
def _confirm_read(dsl: Dsl, window: str) -> None:
    dsl.series.confirm_read(window)


@then(parsers.re(r"the read holds only (?P<held>.+?)(?P<as_set>, as set)?"))
def _confirm_read_holds_only(dsl: Dsl, held: str, as_set: str | None) -> None:
    dsl.series.confirm_read_holds_only(held, as_set=as_set is not None)


@then(parsers.re(rf"the (?:read|list) is of {VERSION}"))
def _confirm_version(dsl: Dsl, version: str) -> None:
    dsl.series.confirm_version(version)


@then(
    parsers.re(
        r"the (?:series read|series list|sheet) is refused because the (?:network|project) "
        r"holds no such (?P<thing>version|network|series|component)"
    )
)
def _confirm_refused(dsl: Dsl, thing: str) -> None:
    dsl.series.confirm_refused(thing)
