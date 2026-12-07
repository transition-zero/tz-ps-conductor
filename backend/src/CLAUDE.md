# tz_ps_conductor

Rules that only a change inside this package can break. `backend/CLAUDE.md` holds the
rest.

- **Do not swap a component handle's dry-run copy in.** Every `ComponentHandle` member
  checks with `is` that the network still holds its component, so a swapped-in copy
  makes the handle refuse.
- **`Project` owns each by-name method; `Network` offers the self-named call over it**
  (`Network.save` over `Project.save_network`, `get_results`, `has_results`,
  `list_versions`, `load_current_network`). A new `Network` call follows the same shape.
- **An edit run looks a component up through its own index, never through a fresh
  listing.** `get_component` scans a listing the network builds again on every call, so one
  call for each edit costs the square of the batch size: at 8,000 edits the scans measured
  16.1 s of a 19.9 s apply phase. `_ComponentsByName` holds that index, and a create or a
  rename clears it because it gives a name the listing does not hold.
