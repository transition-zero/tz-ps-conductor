import type { ParameterGroup } from "@tz-ps-conductor/sdk/generated/model";

// The design's band over each field group, the same in both modes.
export const GROUP_BANDS: Partial<Record<ParameterGroup, string>> = {
	basics: "#78716c",
	electrical: "#7c6cf0",
	capacity: "#3b6fd6",
	costs: "#9a6fb4",
	operation: "#5c7f9e",
	unit_commitment: "#6b7fd8",
	maintenance: "#8a8178",
	time: "#4f7fa6",
};

// Identity, and a group the design gives no colour, take a grey that follows the theme.
export const GREY_BAND =
	"color-mix(in srgb, var(--foreground) 30%, var(--background))";

export const ADD_OUTLINE =
	"border-primary/30 bg-card text-primary hover:bg-accent hover:text-primary aria-expanded:bg-brand/9 aria-expanded:text-primary dark:border-primary/45 dark:bg-card dark:hover:bg-primary/14 dark:aria-expanded:bg-primary/14";
