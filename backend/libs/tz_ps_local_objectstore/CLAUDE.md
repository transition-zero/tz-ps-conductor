# tz_ps_local_objectstore

- **`LocalObjectStore.discard` of an absent key removes no directory,** so a repeated
  discard cannot remove a directory that another write has just made for its object.
