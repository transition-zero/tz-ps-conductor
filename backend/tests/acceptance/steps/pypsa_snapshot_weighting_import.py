import re

from pytest_bdd import given, parsers, then, when

from tests.acceptance.drivers.interfaces import Weighting
from tests.acceptance.dsl.import_ import PYPSA_WEIGHTINGS
from tests.acceptance.dsl.root import Dsl

_CLAUSE = re.compile(r"(?P<names>.+?) weightings? (?:is|are) (?:all )?(?P<values>.+)")
_EVERY = "snapshot"


def _parse_weightings(description: str) -> dict[str, Weighting]:
    """Reads "objective and generators weightings are 3 and whose stores weighting is 1"."""
    weightings: dict[str, Weighting] = {}
    for clause in description.split(" and whose "):
        matched = _CLAUSE.fullmatch(clause)
        if matched is None:
            raise ValueError(f"no weighting can be read from {clause!r}")
        names = matched["names"]
        values = matched["values"]
        parsed: Weighting = (
            [float(value) for value in values.split(", ")] if ", " in values else float(values)
        )
        for name in PYPSA_WEIGHTINGS if names == _EVERY else names.split(" and "):
            weightings[name] = parsed
    return weightings


@given("a project")
def _has_project(dsl: Dsl) -> None:
    dsl.project.has_project()


@given(parsers.re(r"a PyPSA file whose (?P<description>.+)"))
def _has_pypsa_file(dsl: Dsl, description: str) -> None:
    dsl.import_.has_pypsa_file(_parse_weightings(description))


@given(parsers.re(r"a PyPSA network in the notebook whose snapshots each weigh (?P<value>\S+)"))
def _has_pypsa_network(dsl: Dsl, value: str) -> None:
    dsl.import_.has_pypsa_network(dict.fromkeys(PYPSA_WEIGHTINGS, float(value)))


@when(parsers.re(r'the modeller imports the PyPSA file "(?P<template>[^"]+)"'))
def _import_template_file(dsl: Dsl, template: str) -> None:
    dsl.import_.import_file(template)


@when("the modeller imports that file")
def _import_file(dsl: Dsl) -> None:
    dsl.import_.import_file()


@when(
    parsers.re(
        r"the modeller imports the legacy PyPSA file whose snapshot weighting is (?P<value>\S+)"
    )
)
def _import_legacy_file(dsl: Dsl, value: str) -> None:
    dsl.import_.import_legacy_file(float(value))


@when("the modeller imports that network into the project")
def _import_network(dsl: Dsl) -> None:
    dsl.import_.import_network()


@then(parsers.re(r"the import gives no warning about (?P<topic>.+)"))
def _confirm_no_warning_about(dsl: Dsl, topic: str) -> None:
    dsl.import_.confirm_no_warning_about(topic)


@then(
    "comparing the network with the same network built with no snapshot weightings shows no "
    "change to them"
)
def _confirm_weightings_unchanged_against_unweighted(dsl: Dsl) -> None:
    dsl.import_.confirm_weightings_unchanged_against_unweighted()
