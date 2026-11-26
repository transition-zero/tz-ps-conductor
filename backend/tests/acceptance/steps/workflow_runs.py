from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_NUMBER = r"(?P<{}>-?[\d.]+)"
_STEP = r'the step "(?P<step_key>[^"]+)"'
_PASSES = r"passes (?P<first>\d+) to (?P<last>\d+)"


@given(
    parsers.re(
        r"a project with the proving network with (?P<gas_mw>[\d.]+) MW of gas"
        r'(?: in a generator called "(?P<generator>[^"]+)")?'
    )
)
def _has_proving_network(dsl: Dsl, gas_mw: str, generator: str | None) -> None:
    dsl.workflow.has_proving_network(float(gas_mw), generator)


@when(
    parsers.re(
        r"the modeller runs the (?P<workflow>[\w-]+) workflow to its end"
        r"(?: with a pass limit of (?P<pass_limit>\d+))?"
        r"(?: with a gas price of (?P<gas_price>[\d.]+))?"
    )
)
def _run_to_end(dsl: Dsl, workflow: str, pass_limit: str | None, gas_price: str | None) -> None:
    dsl.workflow.run_to_end(
        workflow,
        None if pass_limit is None else int(pass_limit),
        None if gas_price is None else float(gas_price),
    )


@then(parsers.re(r'the workflow run ends "(?P<status>[^"]+)"'))
def _confirm_status(dsl: Dsl, status: str) -> None:
    dsl.workflow.confirm_status(status)


@then(parsers.re(r"the steps of the run are (?P<step_keys>.+)"))
def _confirm_step_keys(dsl: Dsl, step_keys: str) -> None:
    dsl.workflow.confirm_step_keys(step_keys)


@then(parsers.re(r'each step of the run reads "(?P<status>[^"]+)"'))
def _confirm_every_step_status(dsl: Dsl, status: str) -> None:
    dsl.workflow.confirm_every_step_status(status)


@then(parsers.re(rf'{_STEP} reads "(?P<status>[^"]+)"'))
def _confirm_step_status(dsl: Dsl, step_key: str, status: str) -> None:
    dsl.workflow.confirm_step_status(step_key, status)


@then(parsers.re(rf"{_STEP} did not run"))
def _confirm_step_not_run(dsl: Dsl, step_key: str) -> None:
    dsl.workflow.confirm_step_not_run(step_key)


@then(
    parsers.re(
        rf'{_STEP} failed with "(?P<error_type>[^"]+)"'
        r'(?:, with a message that names "(?P<word>[^"]+)")?'
    )
)
def _confirm_step_failed(dsl: Dsl, step_key: str, error_type: str, word: str | None) -> None:
    dsl.workflow.confirm_step_failed(step_key, error_type, word)


@then(parsers.re(rf"the objective of {_STEP} is {_NUMBER.format('objective')} EUR"))
def _confirm_objective(dsl: Dsl, step_key: str, objective: str) -> None:
    dsl.workflow.confirm_objective(step_key, float(objective))


@then("the solves of the passes read")
def _confirm_pass_solves(dsl: Dsl, datatable: list[list[str]]) -> None:
    header, *rows = datatable
    dsl.workflow.confirm_pass_solves([dict(zip(header, row, strict=True)) for row in rows])


@then(
    parsers.re(
        r'the last pass is pass (?P<number>\d+), whose solve reads "(?P<status>[^"]+)" '
        r"at (?P<gas_mw>[\d.]+) MW of gas"
    )
)
def _confirm_last_pass(dsl: Dsl, number: str, status: str, gas_mw: str) -> None:
    dsl.workflow.confirm_last_pass(int(number), status, float(gas_mw))


@then(
    parsers.re(
        rf'the solves of {_PASSES} read "infeasible", each with a reason that names '
        r'"(?P<word>[^"]+)"'
    )
)
def _confirm_infeasible_reasons(dsl: Dsl, first: str, last: str, word: str) -> None:
    dsl.workflow.confirm_infeasible_reasons(int(first), int(last), word)


@then(
    parsers.re(
        rf"the output of the solve of each of {_PASSES} is a result that is not feasible, "
        r"with the same reason and no objective"
    )
)
def _confirm_infeasible_results(dsl: Dsl, first: str, last: str) -> None:
    dsl.workflow.confirm_infeasible_results(int(first), int(last))


@then(
    parsers.re(
        rf"the network in the result of each of {_PASSES} has the status "
        r'"(?P<status>[^"]+)" and the gas of its pass'
    )
)
def _confirm_result_networks(dsl: Dsl, first: str, last: str, status: str) -> None:
    dsl.workflow.confirm_result_networks(int(first), int(last), status)


@then(
    parsers.re(
        rf"the log of the solve run of each of {_PASSES} holds the solver's output, "
        r'which names "(?P<word>[^"]+)"'
    )
)
def _confirm_solver_logs(dsl: Dsl, first: str, last: str, word: str) -> None:
    dsl.workflow.confirm_solver_logs(int(first), int(last), word)


@then(
    parsers.re(
        rf'the solves of {_PASSES} still read "(?P<status>[^"]+)" after '
        rf"{_STEP.replace('step_key', 'later_step')} started"
    )
)
def _confirm_still_reads(dsl: Dsl, first: str, last: str, status: str, later_step: str) -> None:
    dsl.workflow.confirm_still_reads(int(first), int(last), status, later_step)


@then(
    parsers.re(
        r'the current version of the network has the status "(?P<status>[^"]+)" and an '
        rf"objective of {_NUMBER.format('objective')} EUR"
    )
)
def _confirm_current_solved(dsl: Dsl, status: str, objective: str) -> None:
    dsl.workflow.confirm_current_solved(status, float(objective))


@then(parsers.re(r"the current version of the network has (?P<gas_mw>[\d.]+) MW of gas"))
def _confirm_current_gas(dsl: Dsl, gas_mw: str) -> None:
    dsl.workflow.confirm_current_gas(float(gas_mw))


@then(parsers.re(r'the run\'s step "(?P<step_key>[^"]+)" wrote the current version of the network'))
def _confirm_written_by(dsl: Dsl, step_key: str) -> None:
    dsl.workflow.confirm_written_by(step_key)


@then("the network has one version only")
def _confirm_only_starting_version(dsl: Dsl) -> None:
    dsl.workflow.confirm_only_starting_version()
