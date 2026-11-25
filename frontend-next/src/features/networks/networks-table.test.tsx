import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { getListAllNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { fireEvent, renderWithRouter, screen, waitFor } from "@/test/render";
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
	);
});

test("a name the column truncates still shows in full on a hover", async () => {
	// Arrange, Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	expect(await screen.findByRole("link", { name: LONG_NAME })).toHaveAttribute(
		"title",
		LONG_NAME,
	);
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
