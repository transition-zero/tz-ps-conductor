import { http } from "msw";
import { expect, test } from "vitest";
import { getGetNetworkQueryKey } from "#/sdk/generated/networks/networks";
import {
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
	getUpdateNetworkMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import { directory, drop, fakeFile } from "#/test/drop";
import { tree } from "#/test/explorer";
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const BASE = network("Iberia 2035", "iberia-base");
const OTHER = network("Iberia 2035", "iberia-highvre");
const RENAMED = network("Iberia 2035", "iberia-central");

function serveIberia() {
	const state = { renamed: false, sent: undefined as unknown };
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetProjectMockHandler(project("Iberia 2035")),
		getListNetworksMockHandler(() =>
			networkPage(state.renamed ? [RENAMED, OTHER] : [BASE, OTHER]),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		http.get("*/projects/:project/networks/:name", ({ params }) => {
			const held = state.renamed ? RENAMED : BASE;
			if (params.name !== held.name) {
				return problemResponse(404, "network-not-found", "no network");
			}
			return Response.json(held);
		}),
		getUpdateNetworkMockHandler(async ({ request }) => {
			state.sent = await request.json();
			state.renamed = true;
			return RENAMED;
		}),
	);
	return state;
}

async function rename(to: string) {
	await userEvent.click(
		await screen.findByRole("button", { name: "Network actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename network…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	const name = dialog.getByRole("textbox", { name: "Name" });
	await userEvent.clear(name);
	await userEvent.type(name, to);
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));
	return dialog;
}

test("a rename lands on the new name, and the explorer and breadcrumbs follow", async () => {
	// Arrange
	const state = serveIberia();
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await rename(" iberia-central ");

	// Assert
	expect(
		await screen.findByText("Renamed iberia-base to iberia-central."),
	).toBeInTheDocument();
	expect(state.sent).toEqual({ name: "iberia-central" });
	expect(router.state.location.pathname).toBe(
		"/projects/Iberia 2035/networks/iberia-central",
	);
	expect(router.history.length).toBe(1);
	expect(
		screen.getByRole("heading", { level: 1, name: "iberia-central" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "iberia-central" }),
	).toBeInTheDocument();
	expect(
		await tree().findByRole("link", { name: "iberia-central" }),
	).toBeInTheDocument();
	expect(
		tree().queryByRole("link", { name: "iberia-base" }),
	).not.toBeInTheDocument();
});

test("a rename drops the old name's cached reads", async () => {
	// Arrange
	serveIberia();
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { level: 1, name: "iberia-base" });
	const old = getGetNetworkQueryKey("Iberia 2035", "iberia-base")[0];

	// Act
	await rename("iberia-central");
	await screen.findByText("Renamed iberia-base to iberia-central.");

	// Assert
	const cached = queryClient
		.getQueryCache()
		.findAll()
		.map(({ queryKey }) => String(queryKey[0]));
	expect(
		cached.filter((key) => key === old || key.startsWith(`${old}/`)),
	).toEqual([]);
});

test("the dialog starts from the network's own name, and leaving it unchanged sends nothing", async () => {
	// Arrange
	const state = serveIberia();
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Network actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename network…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);

	// Act
	expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(
		"iberia-base",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Rename network" }),
		).not.toBeInTheDocument(),
	);
	expect(state.sent).toBeUndefined();
});

test("another listed network's name is refused in any case, before it is sent", async () => {
	// Arrange
	const state = serveIberia();
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	const dialog = await rename("IBERIA-HIGHVRE");

	// Assert
	expect(
		await dialog.findByText(/A network named iberia-highvre already exists/),
	).toBeInTheDocument();
	expect(state.sent).toBeUndefined();
});

test("a name the API refuses as taken says why, and the dialog stays open", async () => {
	// Arrange
	serveIberia();
	server.use(
		http.patch("*/projects/:project/networks/:name", () =>
			problemResponse(
				409,
				"network-exists",
				"A network named iberia-central already exists.",
			),
		),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	const dialog = await rename("iberia-central");

	// Assert
	expect(
		await dialog.findByText("A network named iberia-central already exists."),
	).toBeInTheDocument();
	expect(router.state.location.pathname).toBe(
		"/projects/Iberia 2035/networks/iberia-base",
	);
});

test("a server that cannot rename a network says so, and the dialog stays open", async () => {
	// Arrange
	serveIberia();
	server.use(
		http.patch("*/projects/:project/networks/:name", () =>
			problemResponse(
				501,
				"network-rename-not-supported",
				"This server cannot rename a network.",
			),
		),
	);
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	const dialog = await rename("iberia-central");

	// Assert
	expect(
		await dialog.findByText("This server cannot rename a network."),
	).toBeInTheDocument();
});

test("a folder dropped on the dialog is ignored, and the rename goes on", async () => {
	// Arrange
	const state = serveIberia();
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Network actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename network…" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Rename network" });
	const dataTransfer = drop(directory("scenarios", [fakeFile("a.nc")]));

	// Act
	fireEvent.dragEnter(dialog, { dataTransfer });
	fireEvent.dragOver(dialog, { dataTransfer });
	fireEvent.drop(dialog, { dataTransfer });
	const name = within(dialog).getByRole("textbox", { name: "Name" });
	await userEvent.clear(name);
	await userEvent.type(name, "iberia-central");
	await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));

	// Assert
	expect(
		await screen.findByText("Renamed iberia-base to iberia-central."),
	).toBeInTheDocument();
	expect(state.sent).toEqual({ name: "iberia-central" });
	expect(
		screen.queryByRole("dialog", { name: /^Import networks into/ }),
	).not.toBeInTheDocument();
});

test("the dialog stays open, disabled, while the rename is in flight", async () => {
	// Arrange
	serveIberia();
	let answer: () => void = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getUpdateNetworkMockHandler(async () => {
			await answered;
			return RENAMED;
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	const dialog = await rename("iberia-central");

	// Assert
	expect(dialog.getByRole("button", { name: "Renaming…" })).toBeDisabled();
	expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
	answer();
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Iberia 2035/networks/iberia-central",
		),
	);
});
