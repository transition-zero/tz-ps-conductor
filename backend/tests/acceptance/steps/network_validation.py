from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'
_UNRESOLVED = (
    rf'{_COMPONENT} names (?P<referred_type>\w+) "(?P<referred>[^"]+)", which the network '
    r"does not hold"
)


@when(
    parsers.re(
        rf'the modeller adds {_COMPONENT} on bus "(?P<bus>[^"]+)" to the network object and '
        r"solves it"
    )
)
def _solve_with_unsaved_component(dsl: Dsl, component_type: str, name: str, bus: str) -> None:
    dsl.run.solve_with_unsaved_component(component_type, name, bus)


@then(parsers.re(rf"the addition is refused because {_UNRESOLVED}"))
def _confirm_addition_refused(
    dsl: Dsl, component_type: str, name: str, referred_type: str, referred: str
) -> None:
    dsl.component.confirm_addition_refused(component_type, name, referred_type, referred)


@then(parsers.re(rf"the solve is refused because {_UNRESOLVED}"))
def _confirm_solve_refused(
    dsl: Dsl, component_type: str, name: str, referred_type: str, referred: str
) -> None:
    dsl.run.confirm_solve_refused_as_unresolved(component_type, name, referred_type, referred)


@then(parsers.re(rf"the network holds no {_COMPONENT}"))
def _confirm_absent(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.component.confirm_absent(component_type, name)


@then("the addition makes no new version of the network")
def _confirm_no_new_version(dsl: Dsl) -> None:
    dsl.component.confirm_no_new_version()


@then("the solve makes no new version of the network")
def _confirm_solve_made_no_version(dsl: Dsl) -> None:
    dsl.run.confirm_no_new_version()
