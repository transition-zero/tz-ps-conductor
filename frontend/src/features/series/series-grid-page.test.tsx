import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	refusedIndexedDbWrites,
	refuseIndexedDbWrites,
} from "#/test/indexed-db";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import {
	arrangeSeries,
	openSheet,
	serveSeries,
	serveTypeSeries,
} from "#/test/series";
import { forgetLoadedSeriesDrafts } from "./series-draft-store";

const PAGE =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series/p_max_pu";

async function renderPage() {
	const rendered = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });
	return rendered;
}

async function cell(row: number, component: string) {
	return screen.findByTestId(gridTestId.cell(String(row), component));
}

async function editCell(row: number, component: string, text: string) {
	await userEvent.dblClick(await cell(row, component));
	const input = await screen.findByRole("textbox", {
		name: `${component} at ${["2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T02:00"][row]}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

test("the grid shows a column per generator by timestep, with the fallback where none is held", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });

	// Act
	await renderPage();

	// Assert
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2");
	expect(await cell(1, "ES1-ccgt")).toHaveTextContent("1");
	expect(
		screen.getByTestId(gridTestId.cell("2", "timestep")),
	).toHaveTextContent("2030-01-01T02:00");
	expect(screen.getByText("per unit · no series")).toBeInTheDocument();
});

test("an edit is kept in the series draft and survives a reload", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const { unmount } = await renderPage();

	// Act
	await editCell(1, "ES1-solar", "0.5");
	expect(await screen.findByText("1 cell edited")).toBeInTheDocument();
	unmount();
	forgetLoadedSeriesDrafts();
	await renderPage();

	// Assert
	await waitFor(async () =>
		expect(await cell(1, "ES1-solar")).toHaveTextContent("0.5"),
	);
	expect(screen.getByText("1 cell edited")).toBeInTheDocument();
});

test("when the browser refuses to store the draft, a warning says once that a reload loses the edits", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	refuseIndexedDbWrites();
	await renderPage();

	// Act
	await editCell(1, "ES1-solar", "0.5");
	await editCell(2, "ES1-solar", "0.6");
	await waitFor(() => expect(refusedIndexedDbWrites()).toBe(2));

	// Assert
	expect(
		await screen.findByText("This browser would not store your edits"),
	).toBeInTheDocument();
	expect(
		screen.getAllByText(
			"They are kept in this tab only and will be lost if the page reloads. Save them soon.",
		),
	).toHaveLength(1);
	expect(screen.getByText("2 cells edited")).toBeInTheDocument();
});

test("a cell that is not a number is kept and marked", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();

	// Act
	await editCell(1, "ES1-solar", "abc");

	// Assert
	expect(
		await within(await cell(1, "ES1-solar")).findByText("abc"),
	).toHaveAttribute("aria-invalid", "true");
});

test("the series sheet opens the grid for its attribute", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.1, 0.2, 0.3], ["2030-01-01T00:00"]);
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");

	// Act
	await userEvent.click(sheet.getByRole("link", { name: "Edit in grid" }));

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: /p_max_pu/ }),
	).toBeInTheDocument();
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.1");
});
