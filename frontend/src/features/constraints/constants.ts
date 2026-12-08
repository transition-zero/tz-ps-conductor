import type { Figures } from "@/features/constraints/constraint-results";

// The Components tab's url token for a network's custom constraints, which are not a
// component type and are listed beside them.
export const CUSTOM_CONSTRAINTS = "custom_constraints";

// The framework's own constraint components' url token, whose results the network's
// results read holds beside the custom constraints'.
export const GLOBAL_CONSTRAINTS = "global_constraints";

export const EXPRESSION_FIELDS: Readonly<Record<string, readonly string[]>> = {
	[CUSTOM_CONSTRAINTS]: ["expression"],
};

export const RESULT_FIGURES: readonly (keyof Figures)[] = [
	"value",
	"slack",
	"dual",
	"binding",
];

export const MULTILINE_FIELDS: Readonly<Record<string, readonly string[]>> = {
	[CUSTOM_CONSTRAINTS]: ["description"],
};
