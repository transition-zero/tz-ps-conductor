from __future__ import annotations

import hashlib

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
    # The hash goes first, so bytes that are not UTF-8 are a changed module.
    if hashlib.sha256(content).hexdigest() != code_hash:
        raise StoredModuleChangedError(
            f"the module stored under the run's code hash {code_hash!r} has another hash"
        )
    return content.decode("utf-8")
