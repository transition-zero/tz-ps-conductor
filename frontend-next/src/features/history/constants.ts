// The compare's tracks: Base and Compare side by side on a narrow screen; from `lg`,
// a names column of 7, then Base and Compare of 5 each, and 3 left for the change.
export const COMPARE_GRID = "grid grid-cols-2 gap-4 lg:grid-cols-20";

export const COMPARE_NAME = "col-span-2 min-w-0 lg:col-span-7";

export const COMPARE_VALUE = "min-w-0 lg:col-span-5";

export const COMPARE_BASE = "lg:col-start-8";

export const COMPARE_COMPARE = "col-start-2 lg:col-start-13";

// A row's Changes holds its place at all times and shows while the row is hovered,
// holds focus or has the menu's highlight, and always where there is no hover.
export const CHANGES_REVEAL =
	"pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 group-has-data-highlighted/row:pointer-events-auto group-has-data-highlighted/row:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100";

export const CHANGES_SLOT = "w-18 shrink-0";
