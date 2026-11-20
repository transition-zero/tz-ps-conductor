import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { tree } from "#/test/explorer";
import { network, networkPage } from "#/test/fixtures";
import { serveIberiaWithBase } from "#/test/networks";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

async function deleteFromRow(name: string) {
	const actions = within(
		await screen.findByTestId(gridTestId.cell(name, "actions")),
	);
	await userEvent.click(
		actions.getByRole("button", { name: `${name} actions` }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete network" }),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Delete",
		}),
	);
}

test("the networks grid counts its networks and filters them", async () => {
	// Arrange
	serveIberiaWithBase();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	await screen.findByTestId(gridTestId.rowNode("iberia-highvre"));
	expect(
		within(screen.getByRole("main")).getByText("2 networks"),
	).toBeInTheDocument();

	// Act
	await userEvent.type(screen.getByLabelText("Filter…"), "highvre");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.rowNode("iberia-base")),
		).not.toBeInTheDocument(),
	);
	expect(
		screen.getByTestId(gridTestId.rowNode("iberia-highvre")),
	).toBeInTheDocument();
});

test("a click anywhere on a network's row opens the network", async () => {
	// Arrange
	serveIberiaWithBase();
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
	});

	// Act
	await userEvent.click(
		await screen.findByTestId(gridTestId.cell("iberia-highvre", "created")),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Iberia 2035/networks/iberia-highvre",
		),
	);
});

test("a click on a row's actions button opens its menu, not the network", async () => {
	// Arrange
	serveIberiaWithBase();
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
	});
	const actions = within(
		await screen.findByTestId(gridTestId.cell("iberia-highvre", "actions")),
	);

	// Act
	await userEvent.click(
		actions.getByRole("button", { name: "iberia-highvre actions" }),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Delete network" }),
	).toBeInTheDocument();
	expect(router.state.location.pathname).toBe("/projects/Iberia 2035");
});

test("deleting a network from its row takes it out of the grid and the tree", async () => {
	// Arrange
	const state = serveIberiaWithBase();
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
	const state = serveIberiaWithBase();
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
	const state = serveIberiaWithBase();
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

test("the framework column shows the framework's name, whatever the case of the stored value", async () => {
	// Arrange
	serveIberiaWithBase();
	server.use(
		getListNetworksMockHandler(
			networkPage([
				network("Iberia 2035", "iberia-base", { framework: "pypsa" }),
				network("Iberia 2035", "iberia-odd", { framework: "unlisted" }),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("iberia-base", "framework")),
		).toHaveTextContent(/^PyPSA$/),
	);
	expect(
		screen.getByTestId(gridTestId.cell("iberia-odd", "framework")),
	).toHaveTextContent(/^unlisted$/);
});
