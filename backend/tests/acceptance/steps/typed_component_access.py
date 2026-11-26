from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'


@when(parsers.re(rf"the modeller looks up {_COMPONENT} by its class"))
def _find_by_class(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.network_object.find_by_class(component_type, name)


@when("the modeller looks up and lists components of a class another framework declares")
def _find_by_foreign_class(dsl: Dsl) -> None:
    dsl.network_object.find_by_foreign_class()


@when(
    parsers.re(
        rf"the modeller attaches {_COMPONENT} by its class"
        r"(?:, with an? (?P<attribute>\w+) of (?P<value>.+))?"
    )
)
def _add_by_class(
    dsl: Dsl, component_type: str, name: str, attribute: str | None, value: str | None
) -> None:
    dsl.network_object.add_by_class(component_type, name, attribute, value or "")


@when(
    parsers.re(
        rf"the modeller replaces {_COMPONENT} by its class, with an? (?P<attribute>\w+) of "
        r"(?P<value>.+)"
    )
)
def _add_or_replace_by_class(
    dsl: Dsl, component_type: str, name: str, attribute: str, value: str
) -> None:
    dsl.network_object.add_or_replace_by_class(component_type, name, attribute, value)


@when(
    parsers.re(
        rf"the modeller detaches {_COMPONENT} by its (?P<form>class|type and name)"
        r"(?P<if_present>, if present)?"
    )
)
def _remove_by_form(
    dsl: Dsl, component_type: str, name: str, form: str, if_present: str | None
) -> None:
    dsl.network_object.remove_by_form(component_type, name, form, if_present=if_present is not None)


@then(
    parsers.re(
        rf"the lookup finds {_COMPONENT} as an? \w+ with an? (?P<attribute>\w+) of (?P<value>.+)"
    )
)
def _confirm_found(dsl: Dsl, component_type: str, name: str, attribute: str, value: str) -> None:
    dsl.network_object.confirm_found(component_type, name, attribute, value)


@then(
    parsers.re(
        rf"{_COMPONENT} is found by its class(?:, with an? (?P<attribute>\w+) of (?P<value>.+))?"
    )
)
def _confirm_found_by_class(
    dsl: Dsl, component_type: str, name: str, attribute: str | None, value: str | None
) -> None:
    dsl.network_object.confirm_found_by_class(component_type, name, attribute, value or "")


@then("the lookup and the listing are each refused as a type the framework does not declare")
def _confirm_refused_as_undeclared_type(dsl: Dsl) -> None:
    dsl.network_object.confirm_refused_as_undeclared_type()


@then("the network object is answered")
def _confirm_answered_network_object(dsl: Dsl) -> None:
    dsl.network_object.confirm_answered_network_object()


@then(parsers.re(rf"the attach is refused because the network object already holds {_COMPONENT}"))
def _confirm_refused_as_taken(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.network_object.confirm_refused_as_taken(component_type, name)


@then(parsers.re(rf"the detach answers the {_COMPONENT} the network object held"))
def _confirm_removed(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.network_object.confirm_removed(component_type, name)


@then("the detach answers nothing")
def _confirm_answered_nothing(dsl: Dsl) -> None:
    dsl.network_object.confirm_answered_nothing()
