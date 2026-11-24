import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import { getListAllNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { useProjectsView } from "@/features/projects/use-projects-view";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const projects: Project[] = [
	getGetProjectResponseMock({ name: "alpha", network_count: 0 }),
	getGetProjectResponseMock({ name: "beta", network_count: 0 }),
];

test("Space on a name cell ticks the row", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler({ items: [], total: 0, limit: 0, offset: 0 }),
		getListProjectsMockHandler({
			items: projects,
			total: projects.length,
			limit: projects.length,
			offset: 0,
		}),
		getListAllNetworksMockHandler({ items: [], total: 0, limit: 0, offset: 0 }),
	);
	useProjectsView.setState({ view: "table" });
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: "/projects" });
	const name = await screen.findByTestId(
		gridTestId.cell("alpha", "name"),
		{},
		{ timeout: 5000 },
	);
	act(() => name.focus());

	// Act
	await user.keyboard(" ");

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.selectionColumnCheckbox("alpha")),
		).toBeChecked(),
	);
	expect(
		within(screen.getByRole("toolbar")).getByText("1 selected"),
	).toBeVisible();
}, 15000);
