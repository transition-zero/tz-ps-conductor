import axe from "axe-core";
import { expect, test } from "vitest";
import { ChartReadout } from "@/components/chart/readout";
import type { ChartEntry } from "@/components/chart/types";
import { renderWithQuery as render, screen, within } from "@/test/render";

const ELEVEN: ChartEntry[] = Array.from({ length: 11 }, (_, index) => ({
	label: `Unit ${index + 1}`,
	colour: "#000000",
	values: [index + 1],
	negative: [0],
}));

test("a readout capped at ten rows keeps its + N more line within its room", () => {
	// Act
	// The card, ten rows and the + N more line take 274px.
	render(
		<ChartReadout
			hovered={0}
			entries={ELEVEN}
			positions={{ kind: "groups", names: ["A"] }}
			unit="MW"
			total={false}
			room={272}
		/>,
	);

	// Assert
	const readout = screen.getByRole("status");
	expect(within(readout).getAllByRole("listitem")).toHaveLength(9);
	expect(within(readout).getByText("+ 2 more")).toBeInTheDocument();
});

test("a hovered readout has no accessibility violations", async () => {
	// Act
	const { container } = render(
		<ChartReadout
			hovered={0}
			entries={ELEVEN}
			positions={{
				kind: "time",
				snapshots: [{ index: 0, label: "2011-01-01" }],
			}}
			unit="MW"
			total
		/>,
	);

	// Assert
	expect(screen.getByText("1 Jan 2011")).toBeInTheDocument();
	expect((await axe.run(container)).violations).toEqual([]);
});

test("a compact readout gives the position and the drawn entry's value, and a gap as a dash though a dashed reference has a value", () => {
	// Arrange
	const entries: ChartEntry[] = [
		{
			label: "Draft",
			colour: "#000000",
			values: [0.5, Number.NaN],
			negative: [],
		},
		{
			label: "Saved",
			colour: "#999999",
			dashed: true,
			values: [Number.NaN, 0.8],
			negative: [],
		},
	];
	const positions = { kind: "groups" as const, names: ["A", "B"] };

	// Act
	const { rerender } = render(
		<ChartReadout
			compact
			hovered={0}
			entries={entries}
			positions={positions}
			unit="MW"
			total={false}
		/>,
	);
	const first = screen.getByRole("status").textContent;
	rerender(
		<ChartReadout
			compact
			hovered={1}
			entries={entries}
			positions={positions}
			unit="MW"
			total={false}
		/>,
	);

	// Assert
	expect(first).toBe("A0.5");
	expect(screen.getByRole("status")).toHaveTextContent(/^B—$/);
});
