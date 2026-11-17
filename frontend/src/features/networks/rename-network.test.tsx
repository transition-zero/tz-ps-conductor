import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
	getUpdateNetworkMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { http } from "msw";
import { expect, test } from "vitest";
import {
	draftsSettled,
	forgetLoadedDrafts,
	loadDraft,
	loadSeriesDraft,
	writeSeriesDraft,
} from "#/features/components/draft/store";
import { storeDraft, storedDraft } from "#/test/draft";
import { directory, drop, fakeFile } from "#/test/drop";
import { tree } from "#/test/explorer";
import {
	network,
	networkPage,
	project,
	projectPage,
	version,
} from "#/test/fixtures";
import { refuseIndexedDbWrites } from "#/test/indexed-db";
import { problemResponse } from "#/test/problem";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { arrangeSeries, LABELS, serveTypeSeries } from "#/test/series";
import { server } from "#/test/server";

const BASE = network("Iberia 2035", "iberia-base");
const OTHER = network("Iberia 2035", "iberia-highvre");
const RENAMED = network("Iberia 2035", "iberia-central");

function serveIberia(held: Partial<Network> = {}) {
	const state = { renamed: false, sent: undefined as unknown };
	const renamed = { ...RENAMED, ...held };
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetProjectMockHandler(project("Iberia 2035")),
		getListNetworksMockHandler(() =>
			networkPage(state.renamed ? [renamed, OTHER] : [BASE, OTHER]),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		http.get("*/projects/:project/networks/:name", ({ params }) => {
			const shown = state.renamed ? renamed : { ...BASE, ...held };
			if (params.name !== shown.name) {
				return problemResponse(404, "network-not-found", "no network");
			}
			return Response.json(shown);
		}),
		http.get(
			"*/projects/:project/networks/:name/versions/:version",
			({ params }) =>
				state.renamed &&
				params.name === RENAMED.name &&
				params.version === RENAMED.version_id
					? Response.json(
							version(2, "Rename network", {
								version_id: RENAMED.version_id ?? "",
								parent_version_id: BASE.version_id,
							}),
						)
					: problemResponse(404, "version-not-found", "no version"),
		),
		getUpdateNetworkMockHandler(async ({ request }) => {
			state.sent = await request.json();
			state.renamed = true;
			return renamed;
		}),
	);
	return state;
}

const DRAFTED = [
	{
		op: "update",
		type: "generators",
		name: "ES1-ccgt",
		patch: { p_nom: 3600 },
		before: { p_nom: 3300 },
	},
];

const SERIES_PAGE =
	"/projects/Iberia%202035/networks/iberia-central/components/generators/series?attribute=p_max_pu";

function storeSeriesDraft(name: string, baseVersion: string) {
	writeSeriesDraft("Iberia 2035", name, {
		baseVersion,
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});
}

function seriesBar() {
	return screen.findByRole("region", { name: "Draft" });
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

test("the rename dialog has no Project field, since a rename keeps the project", async () => {
	// Arrange
	serveIberia();
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Network actions" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename network…" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	expect(dialog.getByRole("textbox", { name: "Name" })).toBeInTheDocument();
	expect(dialog.queryByText("Project")).not.toBeInTheDocument();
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

test("a component draft made before a rename is shown on the renamed network, not stale, and none is left under the old name", async () => {
	// Arrange
	serveIberia();
	storeDraft([...DRAFTED], { baseVersion: BASE.version_id ?? "" });
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("region", { name: "Draft" });

	// Act
	await rename("iberia-central");
	await screen.findByText("Renamed iberia-base to iberia-central.");

	// Assert
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(within(bar).getByText("1 unsaved change")).toBeInTheDocument();
	expect(within(bar).queryByText("STALE")).not.toBeInTheDocument();
	expect(storedDraft({ network: "iberia-base" })).toBeNull();
	expect(storedDraft({ network: "iberia-central" })).toEqual({
		baseVersion: RENAMED.version_id,
		entries: DRAFTED,
	});
});

test("a series draft made before a rename is shown on the renamed network, not stale, and none is left under the old name", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	serveIberia({ timesteps: LABELS, component_counts: { generators: 2 } });
	storeSeriesDraft("iberia-base", BASE.version_id ?? "");
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await rename("iberia-central");
	await screen.findByText("Renamed iberia-base to iberia-central.");
	await router.navigate({ href: SERIES_PAGE });

	// Assert
	const bar = await seriesBar();
	expect(within(bar).getByText("1 series changed")).toBeInTheDocument();
	expect(within(bar).queryByText("STALE")).not.toBeInTheDocument();
	expect(await loadSeriesDraft("Iberia 2035", "iberia-base")).toBeUndefined();
});

test("a series draft moved by a rename is still there after a reload", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	serveIberia({ timesteps: LABELS, component_counts: { generators: 2 } });
	storeSeriesDraft("iberia-base", BASE.version_id ?? "");
	const { unmount } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await rename("iberia-central");
	await screen.findByText("Renamed iberia-base to iberia-central.");

	// Act
	unmount();
	forgetLoadedDrafts();
	await renderWithRouter({ initialLocation: SERIES_PAGE });

	// Assert
	const bar = await seriesBar();
	expect(within(bar).getByText("1 series changed")).toBeInTheDocument();
	expect(within(bar).queryByText("STALE")).not.toBeInTheDocument();
	expect(await loadSeriesDraft("Iberia 2035", "iberia-base")).toBeUndefined();
});

test("a draft already held under the new name is kept, and the old name's draft stays where it was", async () => {
	// Arrange
	serveIberia();
	const held = [{ ...DRAFTED[0], name: "ES1-ocgt" }];
	storeDraft([...DRAFTED], { baseVersion: BASE.version_id ?? "" });
	storeDraft(held, { network: "iberia-central", baseVersion: "v-3" });
	storeSeriesDraft("iberia-base", BASE.version_id ?? "");
	storeSeriesDraft("iberia-central", "v-3");
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await rename("iberia-central");
	await screen.findByText("Renamed iberia-base to iberia-central.");

	// Assert
	expect(storedDraft({ network: "iberia-central" })).toEqual({
		baseVersion: "v-3",
		entries: held,
	});
	expect(storedDraft({ network: "iberia-base" })).toEqual({
		baseVersion: BASE.version_id,
		entries: DRAFTED,
	});
	expect(
		(await loadSeriesDraft("Iberia 2035", "iberia-central"))?.baseVersion,
	).toBe("v-3");
	expect(
		(await loadSeriesDraft("Iberia 2035", "iberia-base"))?.baseVersion,
	).toBe(BASE.version_id);
});

test("a draft another tab stores under the new name while the rename lands is kept, and the old name's draft stays where it was", async () => {
	// Arrange
	serveIberia();
	const other = [{ ...DRAFTED[0], name: "ES1-ocgt" }];
	server.use(
		http.patch("*/projects/:project/networks/:name", () => {
			storeDraft(other, {
				network: "iberia-central",
				baseVersion: "v-3",
				stamp: crypto.randomUUID(),
			});
		}),
	);
	storeDraft([...DRAFTED], { baseVersion: BASE.version_id ?? "" });
	await loadDraft("Iberia 2035", "iberia-central");
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await rename("iberia-central");
	await screen.findByText("Renamed iberia-base to iberia-central.");

	// Assert
	await waitFor(() =>
		expect(storedDraft({ network: "iberia-central" })).toEqual({
			baseVersion: "v-3",
			entries: other,
		}),
	);
	expect(storedDraft({ network: "iberia-base" })).toEqual({
		baseVersion: BASE.version_id,
		entries: DRAFTED,
	});
});

test("a draft edit another tab stores under the old name while the rename lands is kept there", async () => {
	// Arrange
	serveIberia();
	const other = [{ ...DRAFTED[0], name: "ES1-ocgt" }];
	server.use(
		http.patch("*/projects/:project/networks/:name", () => {
			storeDraft(other, {
				baseVersion: BASE.version_id ?? "",
				stamp: crypto.randomUUID(),
			});
		}),
	);
	storeDraft([...DRAFTED], { baseVersion: BASE.version_id ?? "" });
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await rename("iberia-central");
	await screen.findByText("Renamed iberia-base to iberia-central.");

	// Assert
	await waitFor(() =>
		expect(storedDraft({ network: "iberia-base" })).toEqual({
			baseVersion: BASE.version_id,
			entries: other,
		}),
	);
});

test("an old draft another tab migrates under the new name while the rename lands is kept, and the old name's draft stays where it was", async () => {
	// Arrange
	serveIberia();
	const other = [{ ...DRAFTED[0], name: "ES1-ocgt" }];
	server.use(
		http.patch("*/projects/:project/networks/:name", () => {
			storeDraft(other, { network: "iberia-central", baseVersion: "v-3" });
		}),
	);
	storeDraft([...DRAFTED], { baseVersion: BASE.version_id ?? "" });
	await loadDraft("Iberia 2035", "iberia-central");
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await rename("iberia-central");
	await screen.findByText("Renamed iberia-base to iberia-central.");

	// Assert
	await waitFor(() =>
		expect(storedDraft({ network: "iberia-central" })).toEqual({
			baseVersion: "v-3",
			entries: other,
		}),
	);
	expect(storedDraft({ network: "iberia-base" })).toEqual({
		baseVersion: BASE.version_id,
		entries: DRAFTED,
	});
});

test("a draft the browser will not store under the new name leaves the old name's draft where it was", async () => {
	// Arrange
	serveIberia();
	server.use(
		http.patch("*/projects/:project/networks/:name", () => {
			refuseIndexedDbWrites();
		}),
	);
	storeDraft([...DRAFTED], { baseVersion: BASE.version_id ?? "" });
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await rename("iberia-central");
	await screen.findByText("Renamed iberia-base to iberia-central.");
	await draftsSettled();

	// Assert
	expect(storedDraft({ network: "iberia-base" })).toEqual({
		baseVersion: BASE.version_id,
		entries: DRAFTED,
	});
});

test("a draft based on a version older than the one renamed moves, and stays stale", async () => {
	// Arrange
	serveIberia();
	storeDraft([...DRAFTED], { baseVersion: "v-3" });
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await rename("iberia-central");
	await screen.findByText("Renamed iberia-base to iberia-central.");

	// Assert
	const bar = await screen.findByRole("region", { name: "Draft" });
	expect(within(bar).getByText("STALE")).toBeInTheDocument();
	expect(storedDraft({ network: "iberia-central" })?.baseVersion).toBe("v-3");
});
