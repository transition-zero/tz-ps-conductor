from __future__ import annotations

from pydantic import BaseModel
from tz_ps_expressions import list_function_signatures, read_grammar
from tz_ps_models import BuiltIn, Framework, Measure

from tz_ps_http.mcp.chart_tools import list_chart_examples

# A saved constraint holds only these: the grammar's `>`, `<` and `=` reach the parser so
# that the check refuses each with its own message.
_CONSTRAINT_SENSES = ("<=", ">=", "==")
_CHART_EXAMPLES = 4


class ExpressionFunction(BaseModel):
    name: str
    arguments: list[str]
    """A trailing ``?`` marks an optional argument."""
    description: str
    takes_over: bool
    in_constraint: bool


class ExpressionMeasure(BaseModel):
    name: str
    description: str
    unit: str


class ExpressionReference(BaseModel):
    grammar: str
    """``Expression.g4``, the ANTLR grammar the parsers are generated from."""
    functions: list[ExpressionFunction]
    measures: list[ExpressionMeasure]
    """What a chart formula of a solved version may call as ``name(Type)``; a constraint
    may call none."""
    constraint_senses: list[str]
    constraint_examples: list[str]
    chart_examples: list[str]
    quantities: str
    """The resource that lists the quantities a constraint may name, and their filter keys."""


def build_expression_reference(framework: Framework, quantities_uri: str) -> ExpressionReference:
    return ExpressionReference(
        grammar=read_grammar(),
        functions=[
            ExpressionFunction(
                name=signature.name,
                arguments=list(signature.arguments),
                description=signature.description,
                takes_over=signature.over,
                in_constraint=signature.in_constraint,
            )
            for signature in list_function_signatures()
        ],
        measures=[
            *(_build_measure(measure) for measure in framework.measures),
            *(_build_measure(built_in) for built_in in framework.built_ins),
        ],
        constraint_senses=list(_CONSTRAINT_SENSES),
        constraint_examples=list(framework.constraint_examples),
        chart_examples=list_chart_examples(framework)[:_CHART_EXAMPLES],
        quantities=quantities_uri,
    )


def _build_measure(measure: Measure | BuiltIn) -> ExpressionMeasure:
    return ExpressionMeasure(name=measure.name, description=measure.description, unit=measure.unit)
