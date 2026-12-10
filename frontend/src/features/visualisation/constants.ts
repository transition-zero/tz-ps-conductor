import type { ResizeHandleAxis } from "react-grid-layout";
import type { ChartFilter } from "@/features/visualisation/filters";

// One array for a network with no snapshots: the save path memoises on it, so a fresh
// one each render would rebuild the actions.
export const NO_PERIOD: readonly string[] = [];
export const FACET_LIMIT = 12;
export const X_LIMIT = 100;
export const ZOOM_PAUSE = 350;
/**
 * A card header's text toggle, such as Customise or Export: underlined while open, and an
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
export const RUNNING_CHARTS = 6;
// How long the value picker and the number box wait after the last change before they save.
export const FILTER_PAUSE = 300;
// How long the page waits after the last change to a dashboard before it saves, so a
// drag is one request.
export const SAVE_PAUSE = 500;

// The dashboard grid: a row's height and the gap between rows and columns, in pixels.
export const CARD_ROW = 44;
export const CARD_GAP = 16;
// The grid widths, `@3xl` and `@5xl` in pixels, under which every card is full width,
// and under which a card of half width or less is drawn at half.
export const GRID_SINGLE = 768;
export const GRID_HALVES = 1024;
// A chart's plot never shrinks under the smallest height; Fit height gives it the
// preferred one.
export const SMALLEST_PLOT = 140;
export const PREFERRED_PLOT = 280;
// A chart over time with fewer rows than this drops its zoom strip.
export const ZOOM_STRIP_ROWS = 7;
// How many groups a chart by a category keeps at each width, in proportion to it
// (100 × cols / 12, rounded); full view keeps X_LIMIT.
export const GROUPS_KEPT = {
	3: 25,
	4: 33,
	6: 50,
	8: 67,
	9: 75,
	12: 100,
} as const;
export const SMALLEST_CHART = { cols: 3, rows: 5 } as const;
export const CARD_EDGES: ResizeHandleAxis[] = [
	"n",
	"s",
	"e",
	"w",
	"nw",
	"ne",
	"sw",
	"se",
];
// The most points a metric's trend asks for: the finest resolution that fits. Past
// five years even monthly gives more, and the trend takes monthly.
export const TREND_POINTS = 60;

export const NO_FILTER: ChartFilter = Object.freeze({
	match: "all",
	conditions: Object.freeze([]),
});

/** The most numbers a map card's playing read may hold: its series times its steps. */
export const ANSWER_CAP = 200_000;
