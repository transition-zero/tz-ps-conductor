from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl

_METHOD = r'the (?P<framework>PyPSA|Calliope) method "(?P<method>[^"]+)"'
_LABELLED = (
    r'is labelled "(?P<label>[^"]+)", needs (?P<needs>.+), writes (?P<writes>results|inputs)'
)


@then(parsers.re(r"the (?P<framework>PyPSA|Calliope) methods are (?P<methods>.+), in this order"))
def _confirm_method_order(dsl: Dsl, framework: str, methods: str) -> None:
    dsl.framework.confirm_method_order(framework, methods)


@then(parsers.re(rf"{_METHOD} {_LABELLED} and has (?P<objective>an|no) objective"))
def _confirm_method(
    dsl: Dsl, framework: str, method: str, label: str, needs: str, writes: str, objective: str
) -> None:
    dsl.framework.confirm_method(
        framework, method, label=label, needs=needs, writes=writes, has_objective=objective == "an"
    )


@then(parsers.re(rf"{_METHOD} {_LABELLED}, has no objective and takes no options"))
def _confirm_method_without_options(
    dsl: Dsl, framework: str, method: str, label: str, needs: str, writes: str
) -> None:
    dsl.framework.confirm_method(
        framework,
        method,
        label=label,
        needs=needs,
        writes=writes,
        has_objective=False,
        options="none",
    )


@then(parsers.re(rf"{_METHOD} takes the options (?P<options>.+)"))
def _confirm_method_options(dsl: Dsl, framework: str, method: str, options: str) -> None:
    dsl.framework.confirm_method_options(framework, method, options)


@then(parsers.re(rf'{_METHOD} is described as "(?P<description>.+)"'))
def _confirm_method_description(dsl: Dsl, framework: str, method: str, description: str) -> None:
    dsl.framework.confirm_method_description(framework, method, description)
