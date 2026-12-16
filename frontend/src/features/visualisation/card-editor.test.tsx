import type {
	GroupProps,
	LayoutChangedMeta,
	PanelProps,
	SeparatorProps,
} from "react-resizable-panels";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { SETTLE_MS } from "@/features/product-tips/track-settled";
import { CardEditor } from "@/features/visualisation/card-editor";
import { act, fireEvent, renderWithQuery, screen } from "@/test/render";
import { startUserpilot } from "@/test/usage-events";

// jsdom lays nothing out, so the library is replaced by one that lets a test play the
// layouts it would announce.
const panels = vi.hoisted(() => ({
	onLayoutChanged: undefined as GroupProps["onLayoutChanged"],
}));

vi.mock("react-resizable-panels", () => ({
	Group: ({ children, onLayoutChanged }: GroupProps) => {
		panels.onLayoutChanged = onLayoutChanged;
		return <div>{children}</div>;
	},
	Panel: ({ children, panelRef }: PanelProps) => {
		if (panelRef && "current" in panelRef)
			panelRef.current = {
				collapse: () => {},
				expand: () => {},
				getSize: () => ({ asPercentage: 50, inPixels: 500 }),
				isCollapsed: () => false,
				resize: () => {},
			};
		return <div>{children}</div>;
	},
	Separator: ({ "aria-label": label, onDoubleClick }: SeparatorProps) => (
		<hr aria-label={label} onDoubleClick={onDoubleClick} />
	),
}));

const USER: LayoutChangedMeta = { isUserInteraction: true };

beforeEach(() => {
	// A window wide enough to lay the panel beside the card.
	const real = window.matchMedia;
	vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
		...real(query),
		matches: query === "(min-width: 48rem)",
	}));
	onTestFinished(() => vi.mocked(window.matchMedia).mockRestore());
});

afterEach(() => {
	vi.useRealTimers();
});

function renderEditor() {
	renderWithQuery(
		<CardEditor
			dashboardName="Overview"
			heading="Capacity"
			saveState="Saved"
			panelHidden={false}
			onClose={() => {}}
			card={<p>Chart</p>}
			panel={() => {}}
		/>,
	);
}

test("a run of drags on the settings panel's edge sends panel_resized once", () => {
	// Arrange
	const track = startUserpilot();
	renderEditor();
	vi.useFakeTimers();

	// Act
	act(() => {
		panels.onLayoutChanged?.({ "grid-pane": 60, "side-card-editor": 40 }, USER);
		panels.onLayoutChanged?.({ "grid-pane": 55, "side-card-editor": 45 }, USER);
		vi.advanceTimersByTime(SETTLE_MS);
	});

	// Assert
	expect(track.mock.calls).toEqual([
		["panel_resized", { panel: "card_editor", reset: "no" }],
	]);
});

test("a double-click on the settings panel's edge sends panel_resized as a reset", () => {
	// Arrange
	const track = startUserpilot();
	renderEditor();
	vi.useFakeTimers();

	// Act
	act(() => {
		fireEvent.doubleClick(screen.getByRole("separator"));
		vi.advanceTimersByTime(SETTLE_MS);
	});

	// Assert
	expect(track.mock.calls).toEqual([
		["panel_resized", { panel: "card_editor", reset: "yes" }],
	]);
});
