import type { ChartFilter } from "@/features/visualisation/filters";

export const FACET_LIMIT = 12;
export const X_LIMIT = 100;
export const ZOOM_PAUSE = 350;
/**
 * A card header's text toggle, Customise and Show data: underlined while open, and an
 * icon alone in a card under `@2xl` (42rem) wide. Its label takes HEADER_LABEL.
 */
export const HEADER_TOGGLE =
	"relative inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-sm px-1 @max-2xl:w-7 font-medium text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-expanded:underline data-popup-open:underline [&_svg]:size-3.5";
export const HEADER_LABEL = "@max-2xl:sr-only";
// The container queries' widths in rem, `@md` and `@2xl`, for what CSS cannot reach:
// the portalled menu and tooltips.
export const NARROW_CARD = 28;
export const FOLDED_CARD = 42;
export const APPLIED_TINT = 1200;
export const RUNNING_CHARTS = 2;
// How long the value picker and the number box wait after the last change before they save.
export const FILTER_PAUSE = 300;
// How long the page waits after the last change to a dashboard before it saves, so a
// drag is one request.
export const SAVE_PAUSE = 500;

export const NO_FILTER: ChartFilter = Object.freeze({
	match: "all",
	conditions: Object.freeze([]),
});
