import type { ParameterGroup } from "@tz-ps-conductor/sdk/generated/model";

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

export const GREY_BAND =
	"color-mix(in srgb, var(--foreground) 30%, var(--background))";
