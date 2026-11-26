import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import {
	getGetNetworkMockHandler,
	getGetNetworkSnapshotWeightingsMockHandler,
	getListAllNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { captureResizeObservers, clipEvery } from "@/test/clipping";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
} from "@/test/render";
import { server } from "@/test/server";

const LONG_NAME = "second-generation-decarbonisation-pathway";

const page = <T,>(items: T[]) => ({
	items,
	total: items.length,
	limit: items.length,
	offset: 0,
});

const network: NetworkSummary = {
	project: "gb",
	name: LONG_NAME,
	framework: "PyPSA",
	created_at: new Date().toISOString(),
	updated_at: new Date().toISOString(),
	version_id: "v1",
	status: "not_run",
	unfinished_run_status: null,
	component_counts: { buses: 3, lines: 2, generators: 1 },
	snapshot_count: 24,
};

beforeEach(() => {
	server.use(
		getListRunsMockHandler(page([])),
		getListProjectsMockHandler(
			page([getGetProjectResponseMock({ name: "gb" })]),
		),
		getListAllNetworksMockHandler(page([network])),
		getListFrameworkComponentTypesMockHandler({ items: [] }),
		// A hover over a row's link makes the router preload that network's page.
		getGetNetworkMockHandler(),
		getGetNetworkSnapshotWeightingsMockHandler(),
		getListNetworkVersionsMockHandler(),
	);
});

test("a hover over a name the column clips shows the name in full", async () => {
	// Arrange
	clipEvery(HTMLAnchorElement);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: "/" });

	// Act
	await user.hover(await screen.findByRole("link", { name: LONG_NAME }));

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent(LONG_NAME),
	);
}, 20000);

test("a column that grows wider than the name takes the tooltip away", async () => {
	// Arrange
	clipEvery(HTMLAnchorElement);
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: "/" });
	const name = await screen.findByRole("link", { name: LONG_NAME });
	const resize = captureResizeObservers();
	await user.hover(name);
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent(LONG_NAME),
	);

	// Act. The name now fits, as it does after the window or the column grows.
	Reflect.deleteProperty(HTMLAnchorElement.prototype, "scrollWidth");
	act(() => resize());

	// Assert
	await waitFor(() =>
		expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull(),
	);
}, 20000);

test("a keyboard focus on a name cell the column clips shows the name in full", async () => {
	// Arrange. A grid gives the focus to the cell, so the link never takes it.
	clipEvery(HTMLAnchorElement);
	await renderWithRouter({ initialLocation: "/" });
	const cell = await screen.findByTestId(
		gridTestId.cell(`gb/${LONG_NAME}`, "name"),
	);

	// Act
	act(() => cell.focus());

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent(LONG_NAME),
	);
}, 20000);

test("a keyboard focus on a name cell the column shows in full opens no tooltip", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	const cell = await screen.findByTestId(
		gridTestId.cell(`gb/${LONG_NAME}`, "name"),
	);

	// Act
	act(() => cell.focus());

	// Assert
	expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull();
}, 20000);

test("a hover over a name the column shows in full opens no tooltip", async () => {
	// Arrange
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: "/" });

	// Act
	const name = await screen.findByRole("link", { name: LONG_NAME });
	await user.hover(name);

	// Assert
	expect(name).not.toHaveAttribute("data-popup-open");
	expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull();
}, 20000);

test("a drag of the Name header's edge makes the column wider", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	const header = await screen.findByTestId(gridTestId.headerCell("name"));
	const edge = screen.getByTestId(gridTestId.headerResizeHandle("name"));
	const before = Number.parseInt(header.style.width, 10);

	// Act
	fireEvent.mouseDown(edge, { clientX: before });
	fireEvent.mouseMove(document, { clientX: before + 60 });
	fireEvent.mouseUp(document, { clientX: before + 60 });

	// Assert
	await waitFor(() =>
		expect(Number.parseInt(header.style.width, 10)).toBe(before + 60),
	);
}, 20000);

test("a drag on the actions column's edge does not widen it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	const header = await screen.findByTestId(gridTestId.headerCell("actions"));
	const edge = screen.getByTestId(gridTestId.headerResizeHandle("actions"));
	const before = header.style.width;

	// Act
	fireEvent.mouseDown(edge, { clientX: 0 });
	fireEvent.mouseMove(document, { clientX: 60 });
	fireEvent.mouseUp(document, { clientX: 60 });

	// Assert
	expect(header.style.width).toBe(before);
}, 20000);
