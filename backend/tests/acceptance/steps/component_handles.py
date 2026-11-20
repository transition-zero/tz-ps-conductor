from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'
_CURVE = r"(?P<curve>[\w.:, -]+)"


@given(
    parsers.re(
        rf"the network's {_COMPONENT} holds an? (?P<attribute>\w+) "
        rf"(?:of (?P<value>.+)|curve through {_CURVE})"
    )
)
def _has_value(
    dsl: Dsl, component_type: str, name: str, attribute: str, value: str | None, curve: str | None
) -> None:
    dsl.component.has_value(component_type, name, attribute, value or curve or "")


@given(parsers.re(rf"the modeller holds a handle to {_COMPONENT}"))
@when(parsers.re(rf"the modeller takes a handle to {_COMPONENT}"))
def _get_handle(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.network_object.get_handle(component_type, name)


@when(parsers.re(r"the modeller, through the handle, (?P<edits>.+)"))
def _update_through_handle(dsl: Dsl, edits: str) -> None:
    dsl.network_object.update_through_handle(edits)


@given(parsers.re(rf"the modeller removes {_COMPONENT} from the network object"))
def _remove(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.network_object.remove(component_type, name)


@given(
    parsers.re(
        rf'the modeller (?P<verb>adds or replaces|adds) {_COMPONENT} on bus "(?P<bus>[^"]+)" to '
        r"the network object, with an? (?P<attribute>\w+) of (?P<value>.+)"
    )
)
@when(
    parsers.re(
        rf'the modeller (?P<verb>adds or replaces|adds) {_COMPONENT} on bus "(?P<bus>[^"]+)" to '
        r"the network object, with an? (?P<attribute>\w+) of (?P<value>.+)"
    )
)
def _add(
    dsl: Dsl, verb: str, component_type: str, name: str, bus: str, attribute: str, value: str
) -> None:
    dsl.network_object.add(
        component_type, name, bus, attribute, value, replace=verb == "adds or replaces"
    )


@then(parsers.re(rf"the handle reaches {_COMPONENT} of the network object"))
def _confirm_handle_reaches(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.network_object.confirm_handle_reaches(component_type, name)


@then("each edit answered the handle")
def _confirm_handle_answered(dsl: Dsl) -> None:
    dsl.network_object.confirm_handle_answered()


@then(parsers.re(r"the handle reads an? (?P<attribute>\w+) of (?P<value>.+)"))
def _confirm_handle_reads(dsl: Dsl, attribute: str, value: str) -> None:
    dsl.network_object.confirm_handle_reads(attribute, value)


@then(parsers.re(r"the handle reads no (?P<attribute>\w+)"))
def _confirm_handle_reads_nothing(dsl: Dsl, attribute: str) -> None:
    dsl.network_object.confirm_handle_reads(attribute, None)


@then(parsers.re(rf"the handle reads an? (?P<attribute>\w+) curve through {_CURVE}"))
def _confirm_handle_reads_curve(dsl: Dsl, attribute: str, curve: str) -> None:
    dsl.network_object.confirm_handle_reads_curve(attribute, curve)


@then(parsers.re(r"the handle reads no (?P<attribute>\w+) curve"))
def _confirm_handle_reads_no_curve(dsl: Dsl, attribute: str) -> None:
    dsl.network_object.confirm_handle_reads_curve(attribute, None)


@then(parsers.re(r"the handle reads no attribute (?P<attribute>\w+)"))
def _confirm_handle_lacks(dsl: Dsl, attribute: str) -> None:
    dsl.network_object.confirm_handle_lacks(attribute)


@then(parsers.re(rf"the handle answered (?:a curve through {_CURVE}|no curve)"))
def _confirm_handle_answered_curve(dsl: Dsl, curve: str | None) -> None:
    dsl.network_object.confirm_handle_answered_curve(curve)


@then(
    parsers.re(
        r"the edit is refused at the (?P<attributes>.+?)"
        r"(?P<set_curve>, and the refusal names setting a curve)?"
    )
)
def _confirm_refused_at(dsl: Dsl, attributes: str, set_curve: str | None) -> None:
    dsl.network_object.confirm_refused_at(attributes, names_set_curve=set_curve is not None)


@then(
    parsers.re(
        rf"the (?:handle|detach) is refused because the network object does not hold {_COMPONENT}"
    )
)
def _confirm_refused_as_not_held(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.network_object.confirm_refused_as_not_held(component_type, name)


@then(parsers.re(rf"the network object holds no {_COMPONENT}"))
def _confirm_absent(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.network_object.confirm_absent(component_type, name)


@then(parsers.re(rf"the network object's {_COMPONENT} has an? (?P<attribute>\w+) of (?P<value>.+)"))
def _confirm_holds(dsl: Dsl, component_type: str, name: str, attribute: str, value: str) -> None:
    dsl.network_object.confirm_holds(component_type, name, attribute, value)


@then(
    parsers.re(
        rf"the network object holds no results, and {_COMPONENT} holds no (?P<attribute>\w+)"
    )
)
def _confirm_results_dropped(dsl: Dsl, component_type: str, name: str, attribute: str) -> None:
    dsl.network_object.confirm_results_dropped(component_type, name, attribute)
