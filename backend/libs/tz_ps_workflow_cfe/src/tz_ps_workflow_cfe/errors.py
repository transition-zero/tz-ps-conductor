from __future__ import annotations


class CfeError(ValueError): ...


class NodeComponentNotFoundError(CfeError):
    """``add_buyer`` takes the buyer's load, cost and profile from the node's own
    components, and the node has none of the kind it looked for."""


class DuplicateNodeComponentError(CfeError):
    """The node holds more than one component of the kind ``add_buyer`` looked for, so
    nothing says which one the buyer copies."""


class TimeVaryingCostError(CfeError):
    """A cost of the node's own component varies over time, and the buyer's copy of it
    takes one number."""


class BuyerExistsError(CfeError): ...


class BuyerNotFoundError(CfeError): ...


class NoCleanGeneratorError(CfeError):
    """A cap over the buyer's clean generators, where the buyer builds none."""


class UnreportablePremiumError(CfeError):
    """The numbers a cost premium needs are not all there: the base solve answered no
    objective, or the solved network answers none, or the buyer takes no energy."""
