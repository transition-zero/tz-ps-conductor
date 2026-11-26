from __future__ import annotations

from tz_ps_models import build_workflow_code_key, hash_workflow_code
from tz_ps_ports import ObjectNotFoundError, ObjectStore

from tz_ps_workflow.errors import StoredModuleChangedError, StoredModuleNotFoundError


def write_module_text(object_store: ObjectStore, text: str) -> str:
    """Answers the hash that the text is stored under. A second write of equal text writes
    equal bytes."""
    code_hash = hash_workflow_code(text)
    with object_store.open_for_write(build_workflow_code_key(code_hash)) as stream:
        stream.write(text.encode("utf-8"))
    return code_hash


def read_module_text(object_store: ObjectStore, code_hash: str) -> str:
    try:
        stream = object_store.open_for_read_seekable(build_workflow_code_key(code_hash))
    except ObjectNotFoundError:
        raise StoredModuleNotFoundError(
            f"the object store holds no module under the run's code hash {code_hash!r}"
        ) from None
    with stream:
        content = stream.read()
    # A version's hash is taken over the UTF-8 of its text, so bytes that do not decode
    # hash to nothing a version could name: they are a changed module, not a fault here.
    message = f"the module stored under the run's code hash {code_hash!r} has another hash"
    try:
        text = content.decode("utf-8")
    except UnicodeDecodeError:
        raise StoredModuleChangedError(message) from None
    if hash_workflow_code(text) != code_hash:
        raise StoredModuleChangedError(message)
    return text
