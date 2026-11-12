# tz_ps_runner

Rules that only a change inside this package can break. `backend/CLAUDE.md` holds the
run rules other packages can break.

- **Each solve process sends everything through its pipe, never on stdout.** HiGHS
  writes from C to file descriptor 1, which the child shares with the API's console.
- **The child's parent-watch thread waits on a handle and reads nothing,** so on Windows
  it does not block a DLL that loads later. Keep it that way.
- **The worker picks its solver from `get_record`, never from `get_version`,** so no
  input number becomes a Python object in the API process.
- **The runner never writes a handover for a failed solve.** It records the failure as a
  version with a status and no content, so it never learns the warehouse's document
  format.
- **CI has no macOS leg, so test a change to `memory_limit` on a Mac.**
