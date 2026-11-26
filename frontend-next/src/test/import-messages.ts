import type { LocatedMessage } from "@tz-ps-conductor/sdk/generated/model/locatedMessage";

// Each message below is one the server writes. The problems come from the builders in
// `backend/libs/tz_ps_models/src/tz_ps_models/network_import.py` and the warnings from
// the reader's own log lines; both were read off a real import of a file that produces
// them. A message never repeats the place that `component_type`, `name` and `attribute`
// carry, so a client may put the place in front of it.

export const REFUSED_LINK_BUS: LocatedMessage = {
	type: "value-required",
	component_type: "Link",
	name: "l0",
	attribute: "bus0",
	message:
		"The value 5 is not valid, and the component cannot be built without it: Input should be a valid string. Correct the value in the file, then import it again.",
};

// The one problem whose place names no component: one frame holds the series of every
// component of its type. No NetCDF upload has been seen to make one, because the
// projection gives every frame the network's own snapshot index, so only the view's
// handling of the shape is covered here.
export const MISALIGNED_SERIES: LocatedMessage = {
	type: "series-misaligned",
	component_type: "Generator",
	name: null,
	attribute: "p_max_pu",
	message:
		"The series is written over rows that are not the network's own timesteps. Write the series over the file's own timesteps, or leave it out, then import the file again.",
};

export const STRUCTURED_TIMESTEPS: LocatedMessage = {
	type: "structured-timesteps",
	component_type: null,
	name: null,
	attribute: null,
	message:
		"The time axis holds (2030, 2030-01-01 00:00:00), which is several labels rather than one timestep. Write the file's time axis as one flat list of timesteps, then import it again.",
};

export const SKIPPED_ROW: LocatedMessage = {
	type: "network-file-warning",
	component_type: "Carrier",
	name: null,
	attribute: null,
	message:
		"The file holds a row with no name, so it was skipped, losing the 'co2_emissions' it held: a component needs a name",
};

export const VALUE_LEFT_OUT: LocatedMessage = {
	type: "network-file-value-left-out",
	component_type: "Generator",
	name: "g0",
	attribute: "efficiency",
	message:
		"The value 'x' is not valid, so it was left unset: Input should be a valid number, unable to parse string as a number",
};

// What the server writes as an import's `error` for a file the reader could not open.
// `_DIAGNOSIS_BY_LOAD_FAILURE` and `_REMEDY_BY_LOAD_FAILURE`, in
// `backend/src/tz_ps_conductor/network_imports.py`, hold the two halves.
export const UNREADABLE_WORDS =
	"The server could not read this file as a file in this format. Check that the file is complete and that you chose the correct format. Then upload the file again.";

// The cap the import keeps its warnings under, `MAX_KEPT_WARNINGS` in the same module.
// A list shorter than its cap never carries a count of what was left out.
export const MAX_KEPT_WARNINGS = 500;

export function keptWarnings(
	first: LocatedMessage[] = [],
	count = MAX_KEPT_WARNINGS,
): LocatedMessage[] {
	// Plain copies: the reader logs the same warning for each row that holds it, and
	// `keyed` tells two of one text apart.
	const rest = Array.from({ length: count - first.length }, () => SKIPPED_ROW);
	return [...first, ...rest];
}

// A failed import's `error` holds the server's listing of the same problems, which the
// view must never show while `problems` has items. The fixtures carry this sentinel in
// its place: no server writes it, so any of it on screen is the view showing a field it
// must not. The constants above are the texts the view does show, so those stay
// faithful.
export const UNSHOWN_ERROR =
	"<<the server's listing of these problems, which no view may show>>";
