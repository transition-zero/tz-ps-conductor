from __future__ import annotations


class HttpError(ValueError): ...


class ComponentTypeMismatchError(HttpError):
    """The body's ``component_type`` names a different type from the path segment.

    Both may name types this deployment knows, so it is not an unknown component type.
    """


class AmbiguousComponentTypeError(HttpError):
    """The catalogue's two spellings do not pair up one to one: a url token naming more
    than one component type, or a type addressed by more than one url token.

    Nothing forbids it. A framework declares its own vocabulary and knows nothing of its
    siblings, and one framework can declare the clash by itself. It is refused rather
    than resolved because either answer would be wrong for one of them, and which one
    survived would depend on registration order.
    """
