from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'
_UNDECLARED = "a component of a type the framework does not declare"


@when(
    parsers.re(
        r"the modeller, in one chain, sets the snapshots (?P<labels>.+?), then adds "
        r"(?P<components>.+)"
    )
)
def _build_in_one_chain(dsl: Dsl, labels: str, components: str) -> None:
    dsl.network_object.build_in_one_chain(labels, components)


@when(
    parsers.re(
        rf"the modeller detaches {_UNDECLARED} by its type and name(?P<if_present>, if present)?"
    )
)
def _remove_undeclared(dsl: Dsl, if_present: str | None) -> None:
    dsl.network_object.remove_undeclared(if_present=if_present is not None)


@when(
    parsers.re(
        rf"the modeller (?P<call>attaches|replaces) {_COMPONENT} as an object of its class, "
        r"with an? (?P<attribute>\w+) of (?P<value>.+) given beside the object"
    )
)
def _add_by_class_with_value_beside(
    dsl: Dsl, call: str, component_type: str, name: str, attribute: str, value: str
) -> None:
    dsl.network_object.add_by_class_with_value_beside(
        component_type, name, attribute, value, replace=call == "replaces"
    )


@when(parsers.re(rf"the modeller adds {_COMPONENT}, giving its type and its name by keyword"))
def _add_by_keyword(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.network_object.add_by_keyword(component_type, name)


@when(
    parsers.re(
        rf"the modeller (?P<call>adds or replaces|adds) {_COMPONENT} to the network object, "
        r"with the (?P<keyword>\w+) given as an attribute"
    )
)
def _add_with_reserved_keyword(
    dsl: Dsl, call: str, component_type: str, name: str, keyword: str
) -> None:
    dsl.network_object.add_with_reserved_keyword(
        component_type, name, keyword, replace=call == "adds or replaces"
    )


@when(parsers.re(r"the modeller assigns the network object's snapshots (?P<labels>.+)"))
def _assign_snapshots(dsl: Dsl, labels: str) -> None:
    dsl.network_object.assign_snapshots(labels)


@then("the detach is refused because the network object does not hold the component")
def _confirm_undeclared_refused_as_not_held(dsl: Dsl) -> None:
    dsl.network_object.confirm_undeclared_refused_as_not_held()


@then("the call is refused as one the method does not take")
def _confirm_refused_as_call_not_taken(dsl: Dsl) -> None:
    dsl.network_object.confirm_refused_as_call_not_taken()


@then(parsers.re(r"the network object holds no (?P<components>\w+)"))
def _confirm_holds_none(dsl: Dsl, components: str) -> None:
    dsl.network_object.confirm_holds_none(components)


@then(parsers.re(rf"the network object holds {_COMPONENT} and no other (?P=component_type)"))
def _confirm_holds_only(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.network_object.confirm_holds_only(component_type, name)
