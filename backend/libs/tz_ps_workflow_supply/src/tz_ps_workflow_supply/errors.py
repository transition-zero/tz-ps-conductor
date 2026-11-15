from __future__ import annotations


class SupplyError(ValueError): ...


class NodeComponentNotFoundError(SupplyError):
    """``add_consumer`` takes the consumer's load, cost and profile from the node's own
    components, and the node has none of the kind it looked for."""


class DuplicateNodeComponentError(SupplyError):
    """The node holds more than one component of the kind ``add_consumer`` looked for, so
    nothing says which one the consumer copies."""


class TimeVaryingCostError(SupplyError):
    """A cost of the node's own component varies over time, and the consumer's copy of it
    takes one number."""


class ConsumerExistsError(SupplyError): ...


class ConsumerNotFoundError(SupplyError): ...


class NoContractedGeneratorError(SupplyError): ...


class UnreportablePremiumError(SupplyError):
    """The numbers a cost premium needs are not all there: the base solve answered no
    objective, or the solved network answers none, or the consumer takes no energy."""
