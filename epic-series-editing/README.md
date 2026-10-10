# Series editing: design mockups

Mockups for the series editing epic. The design is not decided. Each screen shows the
recommended option, and a `b` or `c` image shows the alternative where the choice
matters. They are rendered with the app's own components and tokens on static data: a
PyPSA network with 8,760 hourly timesteps for 2030. Each image is 1440×860 and has a
`-dark` twin.

| File | Caption |
| --- | --- |
| `01-new-network-time-axis.png` | New network: the time axis is None, Define or Upload CSV. Define takes a start, an inclusive end and a step, and shows the count as you type. |
| `01b-new-network-time-axis-upload.png` | New network, Upload CSV: a one-column file of labels, with its count and its first and last labels. |
| `02-edit-time-axis.png` | Edit time axis, opened from the network page. It uses the same fields. A 3-hour step shows how an end that is not on a step is reported. The axis can be replaced because no series use it. |
| `02b-edit-time-axis-blocked.png` | Edit time axis when series use it (409 `timesteps-have-series`): why the axis cannot be replaced, the series in the way, and Slice to a range instead. |
| `03-series-panel.png` | Recommended: a side sheet from a series cell (`p_max_pu` on `wind_north`), with stats, a placeholder for the chart (later rung), upload, copy, download, template and remove. |
| `03b-series-panel-docked.png` | Alternative: the same panel docked beside the grid. It follows the selected cell and has no overlay. |
| `04-upload-single-column.png` | Upload a one-column CSV: 8,760 values match the time axis, with stats, saved as a new version under a prefilled title. |
| `04b-upload-length-mismatch.png` | One-column CSV with 8,736 values: refused with the count, and Save is off. |
| `04c-upload-into-draft.png` | Alternative (decision 4B): the upload joins the component draft instead of saving at once. |
| `05-upload-two-column-fill.png` | Two-column CSV covering 8,712 of 8,760 timesteps: the timesteps that have no value, fill options (Refuse is the default), a preview with filled values marked, and the fill named in the title. |
| `05b-upload-two-column-unknown-labels.png` | Two-column CSV with 12 rows whose timesteps are not on the axis: the first few are listed, and you choose to refuse the file or ignore those rows. |
| `06-copy-from.png` | Copy from another series: network, type, component and attribute, a warning for MW into per unit, and the source's stats. |
| `06b-copy-from-network-picker.png` | The network picker: only networks in the same project with the same time axis can be chosen. The others are disabled and say why. |
| `07-template-download.png` | Download template: one template for `p_max_pu` on `wind_north`, and the bulk template for all generators, disabled until a later rung. A sample of the CSV is shown. |
| `08-grid-editor.png` | Later rung: a grid of `p_max_pu` with one column per generator and one row per timestep. It shows edited cells, a cell that is not a number with a "Go to" bar, the toolbar, and the draft bar. |
