# Component edits without the series' values

## Goal

Issue #1308, culprit 6. Each edit route loaded the whole network with every series value,
changed one component, and saved the whole network again. On a network of 1000 generators
with one hourly series each, a PATCH of one cell took about 9 s on git and 11 s on
PostgreSQL. The time and the memory grew with the number of series values, not with the
size of the edit.

After this change, an edit route reads the network without its series' values and saves
only the components that it changed. No series value is read or written. The cost of an
edit then grows with the number of components, not with the number of series values.

## The words used here

- **A full load** is `NetworkWarehouse.get_version`: the whole `NetworkModel`, with every
  series value.
- **A stand-in** is a read-only numpy array of a series' length that takes no memory: one
  number of its own, broadcast to the length. Its object identity names the stored series
  that it stands in for, and its number keeps two stand-ins from comparing equal.
- **A change of components** is the new content type of `NetworkWarehouse.update`,
  `ComponentsChange`.

## Decisions

1. **One way to edit stays.** The fluent methods of `Network` remain the only way to edit
   (decision 1 of `2026-10-13-component-edits-in-composer-design.md`). A route edits a
   `NetworkWithoutSeriesValues`, which is a `Network`, with the same calls as before.
2. **Stand-ins, not an absence.** The network read without series values holds a stand-in
   for each input series. A component keeps a series in a field with no copy, and every
   fluent edit moves the field as it is. So an update keeps its component's stand-ins, a
   rename moves them to the new name, a delete drops them, and a component deleted and
   added again holds none. The check that a save runs (`validate`) sees each series with
   its length, so the framework rules that read series attribute names, such as
   Calliope's, give the same answer as on a full load.
3. **The change names the series that it keeps.** A put component carries `kept_series`:
   the identities, in the parent, of the series that it holds under its own key. A save
   builds them from the stand-ins that each changed component holds. A stand-in that is
   not one of the network's own, or a real series, makes the save raise
   `SeriesValuesNotReadError`, as a change of the time axis, the framework, the constraints
   or the name does.
4. **A change is built against the version read.** The save names that version as
   `parent_version_id`, as a whole-model save does. A backend that keeps one version
   (`NON_VERSIONED`) raises `VersionConflictError` when the stored version is another one,
   because a change cannot apply to a document that it was not built from.
5. **A refusal of the warehouse is typed.** A change that does not fit its parent raises
   `ComponentsChangeRefusedError`, a `ValueError`, before anything is written. The composer
   builds every change from the version it read, so no HTTP request can provoke it, and it
   has no HTTP mapping.
6. **The description travels in the change.** `network_description` sets the network's
   description, so the description route edits through the same network and keeps its
   check of the whole network.
7. **A save that changes nothing writes nothing.** A change of components drops the
   outputs, so a save with no edit answers the version read and keeps a solve's results.
   `Project.save_network` refuses this network, because a whole save would write each
   stand-in over its stored series.
8. **`create_run` reads no series values.** It solves a network that it does not edit, so
   a solve of the version read submits the run with no save.

## What each backend does

- **PostgreSQL.** The change reads the keys of the parent's rows and the values of the
  components that it puts, never a series' numbers. A put component's values are compared
  as a whole-model save compares them, so a value that did not change writes no row. A
  kept series stays in its row. A renamed component's series is copied inside the database
  under the new name (`RenamedSeries`).
- **JSON and git.** The change edits the parent's stored document
  (`build_document_with_components`). When it renames no series held in parquet, and drops
  none from a partition that the new document still names, the version keeps the parent's
  partitions as they are, and no partition is read or written. Otherwise DuckDB copies the
  kept series from the parent's parquet, parquet to parquet, and a renamed series takes its
  rows from its old name (`SeriesToCopy.sources`).

## What this leaves

- A delete of a component that holds a series in parquet, on git or JSON, copies the
  partition that held it, because a partition holds one attribute of every component of a
  type. On the network of issue #1308 that is every generator's series.
- `get_network_results` and the results of a run still load the whole network, because no
  other read answers the output series.
- `Project.restore_version`, `Project.copy_network` and `update_timesteps` still load the
  whole network.
