import { http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	getDeleteNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import { openMenu } from "#/test/menu";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

function iberiaWithBase() {
	const state = { deleted: false };
	const base = network("Iberia 2035", "iberia-base");
	const other = network("Iberia 2035", "iberia-highvre");
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetProjectMockHandler(project("Iberia 2035")),
		getListNetworksMockHandler(() =>
			networkPage(state.deleted ? [other] : [base, other]),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		getDeleteNetworkMockHandler(() => {
			state.deleted = true;
		}),
	);
	return state;
}

async function deleteFromRow(name: string) {
	const actions = within(
		await screen.findByTestId(gridTestId.cell(name, "actions")),
	);
	await openMenu(actions.getByRole("button", { name: `${name} actions` }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete network" }),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete",
		}),
	);
}

function tree() {
	return within(screen.getByRole("navigation", { name: "Projects" }));
}

test("deleting a network from its row takes it out of the grid and the tree", async () => {
	// Arrange
	const state = iberiaWithBase();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	expect(
		await tree().findByRole("link", { name: "iberia-base" }),
	).toBeInTheDocument();

	// Act
	await deleteFromRow("iberia-base");

	// Assert
	expect(await screen.findByText("Deleted iberia-base.")).toBeInTheDocument();
	expect(state.deleted).toBe(true);
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode("iberia-base")),
		).not.toBeInTheDocument(),
	);
	expect(
		screen.getByTestId(gridTestId.rowNode("iberia-highvre")),
	).toBeInTheDocument();
	expect(
		tree().queryByRole("link", { name: "iberia-base" }),
	).not.toBeInTheDocument();
	expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
		"Iberia 2035",
	);
});

test("a row whose network someone else deleted counts as already deleted", async () => {
	// Arrange
	const state = iberiaWithBase();
	server.use(
		http.delete("*/projects/:project/networks/:name", () => {
			state.deleted = true;
			return problemResponse(404, "network-not-found", "no network");
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await deleteFromRow("iberia-base");

	// Assert
	expect(
		await screen.findByText("iberia-base was already deleted."),
	).toBeInTheDocument();
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode("iberia-base")),
		).not.toBeInTheDocument(),
	);
	expect(screen.queryByText("no network")).not.toBeInTheDocument();
});

test("confirming again while a delete is in flight sends no second request", async () => {
	// Arrange
	const state = iberiaWithBase();
	let requests = 0;
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.delete("*/projects/:project/networks/:name", async () => {
			requests += 1;
			await held;
			state.deleted = true;
			return new Response(null, { status: 204 });
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await deleteFromRow("iberia-base");
	await waitFor(() => expect(requests).toBe(1));
	await deleteFromRow("iberia-base");
	release();

	// Assert
	expect(await screen.findByText("Deleted iberia-base.")).toBeInTheDocument();
	expect(requests).toBe(1);
	expect(
		screen.queryByText("iberia-base was already deleted."),
	).not.toBeInTheDocument();
});
