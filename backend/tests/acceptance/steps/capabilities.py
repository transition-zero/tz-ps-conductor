from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl


@then("the server keeps the history of each network")
def _confirm_keeps_history(dsl: Dsl) -> None:
    dsl.capability.confirm_keeps_history()


@then(parsers.re(r'the server keeps no history of a network, and says "(?P<detail>[^"]+)"'))
def _confirm_keeps_no_history(dsl: Dsl, detail: str) -> None:
    dsl.capability.confirm_keeps_no_history(detail)


@then("the server keeps the measures a run computes")
def _confirm_keeps_run_measures(dsl: Dsl) -> None:
    dsl.capability.confirm_keeps_run_measures()


@then("the server reads and writes network files")
def _confirm_reads_network_files(dsl: Dsl) -> None:
    dsl.capability.confirm_reads_network_files()


@then(
    parsers.re(
        r'the server lists the "(?P<file_format>[^"]+)" format, titled "(?P<title>[^"]+)", '
        r'for (?P<framework>\S+) files ending in "(?P<file_extension>[^"]+)"'
    )
)
def _confirm_file_format_listed(
    dsl: Dsl, file_format: str, title: str, framework: str, file_extension: str
) -> None:
    dsl.capability.confirm_file_format_listed(file_format, title, framework, file_extension)


@then(
    parsers.re(
        r"the server (?P<abilities>can import and export|can neither import nor export) "
        r'"(?P<file_format>[^"]+)" files'
    )
)
def _confirm_file_format_abilities(dsl: Dsl, abilities: str, file_format: str) -> None:
    dsl.capability.confirm_file_format_abilities(file_format, abilities)
