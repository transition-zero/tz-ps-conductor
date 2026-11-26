import json
import re

from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_QUOTED = re.compile(r'"([^"]+)"')


@when("the modeller submits a run with these solve options")
def _submit_with_options(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.run.submit_with_options([(option, json.loads(value)) for option, value in datatable[1:]])


@when(
    parsers.re(
        r'the modeller submits a run (?:with method "(?P<method>[^"]+)" and )?'
        r'(?:with )?solve option "(?P<option>[^"]+)" set to (?P<value>.+)'
    )
)
def _submit_with_option(dsl: Dsl, method: str | None, option: str, value: str) -> None:
    dsl.run.submit_with_options([(option, json.loads(value))], method)


@then("the run keeps the solve options it was submitted with")
def _confirm_solve_params_kept(dsl: Dsl) -> None:
    dsl.run.confirm_solve_params_kept()


@then("the run keeps no solve options")
def _confirm_no_solve_params(dsl: Dsl) -> None:
    dsl.run.confirm_no_solve_params()


@then(parsers.re(r'the run reports "(?P<attribute>\w+)" for (?P<component>\w+ "[^"]+")'))
def _confirm_output_reported(dsl: Dsl, attribute: str, component: str) -> None:
    dsl.run.confirm_output_reported(component, attribute)


@then(parsers.re(r'the run reports no "(?P<attribute>\w+)" for any (?P<component_type>\w+)'))
def _confirm_no_output(dsl: Dsl, attribute: str, component_type: str) -> None:
    dsl.run.confirm_no_output(component_type, attribute)


@then("the second run solved the version the first run saved")
def _confirm_second_solved_version_first_saved(dsl: Dsl) -> None:
    dsl.run.confirm_second_solved_version_first_saved()


@then("the results of each run are at the version it saved, which names that run")
def _confirm_each_run_saved_own_results(dsl: Dsl) -> None:
    dsl.run.confirm_each_run_saved_own_results()


@then(
    parsers.re(
        r"the run is refused because the solve options are not valid at "
        r'(?P<params>"[^"]+"(?:, "[^"]+")*(?: and "[^"]+")?)'
    )
)
def _confirm_solve_params_refused(dsl: Dsl, params: str) -> None:
    dsl.run.confirm_solve_params_refused(_QUOTED.findall(params))
