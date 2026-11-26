import { expect, test } from "vitest";
import { ChartReadout } from "@/components/chart/readout";
import { ChartStoreContext, createChartStore } from "@/components/chart/store";
import type { ChartEntry } from "@/components/chart/types";
import { renderWithQuery as render, screen, within } from "@/test/render";

const ELEVEN: ChartEntry[] = Array.from({ length: 11 }, (_, index) => ({
	label: `Unit ${index + 1}`,
	colour: "#000000",
	values: [index + 1],
	negative: [0],
}));

test("a readout capped at ten rows keeps its + N more line within its room", () => {
	// Arrange
	const store = createChartStore();
	store.getState().hover(0);

	// Act
	// The card, ten rows and the + N more line take 274px.
	render(
		<ChartStoreContext value={store}>
			<ChartReadout
				entries={ELEVEN}
				positions={{ kind: "groups", names: ["A"] }}
				unit="MW"
				total={false}
				room={272}
			/>
		</ChartStoreContext>,
	);

	// Assert
	const readout = screen.getByRole("status");
	expect(within(readout).getAllByRole("listitem")).toHaveLength(9);
	expect(within(readout).getByText("+ 2 more")).toBeInTheDocument();
});
