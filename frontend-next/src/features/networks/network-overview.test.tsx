import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	Network,
	NetworkSummary,
	NetworkUpdate,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getListNetworksQueryKey,
	getListNetworksQueryOptions,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getDeleteNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
	getUpdateNetworkMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetRunResponseMock,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const NETWORK = "/projects/gb/networks/zonal";

type Sent = { ifMatch: string | null; name: string; data: NetworkUpdate };

let current: Network;
let earlier: Network;
let summaries: NetworkSummary[];
let allNetworkReads: number;
let networkReads: number;

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

function summary(name: string): NetworkSummary {
	return {
		project: "gb",
		name,
		framework: "PyPSA",
		created_at: "2026-11-01T00:00:00Z",
		updated_at: "2026-11-01T00:00:00Z",
		version_id: "v2",
		status: "not_run",
		unfinished_run_status: null,
		component_counts: {},
		snapshot_count: 24,
	};
}

function version(id: string, number: number): NetworkVersion {
	return {
		version_id: id,
		version_number: number,
		title: `Edit ${number}`,
		created_at: "2026-11-01T00:00:00Z",
	};
}

function problem(status: number, type: string, detail: string) {
	return HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

beforeEach(() => {
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "PyPSA",
		version_id: "v2",
		description: "Great Britain in 20 zones.",
	});
	earlier = { ...current, version_id: "v1", description: "The first cut." };
	summaries = [summary("zonal"), summary("solved")];
	allNetworkReads = 0;
	networkReads = 0;
	server.use(
		http.get("*/projects/:project/networks/:name", ({ request, params }) => {
			if (params.name !== current.name)
				return problem(404, "/problems/network-not-found", "No such network.");
			networkReads += 1;
			const asked = new URL(request.url).searchParams.get("version");
			return HttpResponse.json(asked === "v1" ? earlier : current);
		}),
		getGetNetworkVersionMockHandler(({ params }) =>
			version(String(params.versionId), params.versionId === "v1" ? 1 : 2),
		),
		getListNetworkVersionsMockHandler({
			items: [version("v2", 2), version("v1", 1)],
		}),
		getListNetworksMockHandler(() => page(summaries)),
		getListAllNetworksMockHandler(() => {
			allNetworkReads += 1;
			return page(summaries);
		}),
		getListProjectsMockHandler(
			page([getGetProjectResponseMock({ name: "gb", network_count: 2 })]),
		),
		getListRunsMockHandler(page([])),
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
		}),
	);
});

function updateSucceeds() {
	const sent: Sent[] = [];
	server.use(
		getUpdateNetworkMockHandler(async ({ request, params }) => {
			const data = await request.json();
			sent.push({
				ifMatch: request.headers.get("If-Match"),
				name: String(params.name),
				data,
			});
			current = {
				...current,
				...data,
				version_id: `v${sent.length + 2}`,
			};
			return current;
		}),
	);
	return sent;
}

function updateRefused(status: number, type: string, detail: string) {
	const sent: Sent[] = [];
	server.use(
		http.patch(`*${NETWORK}`, async ({ request }) => {
			sent.push({
				ifMatch: request.headers.get("If-Match"),
				name: "zonal",
				data: (await request.json()) as NetworkUpdate,
			});
			return problem(status, type, detail);
		}),
	);
	return sent;
}

function header() {
	const title = screen.getByRole("heading", { level: 1 });
	return within(title.closest("section") as HTMLElement);
}

async function renameTo(name: string) {
	await userEvent.click(await screen.findByRole("button", { name: "zonal" }));
	const input = screen.getByRole("textbox", { name: "Network name" });
	await userEvent.clear(input);
	await userEvent.type(input, `${name}{Enter}`);
	return input;
}

async function describeAs(text: string) {
	await userEvent.click(
		await screen.findByRole("button", { name: "Great Britain in 20 zones." }),
	);
	const input = screen.getByRole("textbox", { name: "Description" });
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
	return input;
}

test("the Overview's header shows the network's name and description, and no actions", async () => {
	await renderWithRouter({ initialLocation: NETWORK });

	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal" }),
	).toBeVisible();
	expect(header().getByText("Great Britain in 20 zones.")).toBeVisible();
	expect(header().queryByRole("button", { name: /Make a copy/ })).toBeNull();
	expect(header().queryByRole("button", { name: /menu|actions/ })).toBeNull();
});

test("the title stays on one line, and the description keeps its line breaks", async () => {
	current = { ...current, description: "Twenty zones.\nOne day." };

	await renderWithRouter({ initialLocation: NETWORK });

	const title = await screen.findByRole("button", { name: "zonal" });
	expect(title).toHaveClass("truncate", "whitespace-nowrap");
	expect(title).not.toHaveClass("whitespace-pre-line");
	expect(
		screen.getByRole("button", { name: /Twenty zones\.\s+One day\./ }),
	).toHaveClass("whitespace-pre-line");
});

test("a network without a description says so", async () => {
	current = { ...current, description: "" };

	await renderWithRouter({ initialLocation: NETWORK });

	expect(await screen.findByText("No description.")).toBeVisible();
});

test("an earlier version's Overview reads that version and offers no actions and no editing", async () => {
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });

	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal" }),
	).toBeVisible();
	expect(header().getByText("The first cut.")).toBeVisible();
	expect(header().queryByRole("button")).toBeNull();
	await userEvent.click(header().getByText("zonal"));
	expect(screen.queryByRole("textbox")).toBeNull();
});

test("an unknown version's Overview draws Not found", async () => {
	server.use(
		http.get("*/projects/:project/networks/:name", ({ request }) =>
			new URL(request.url).searchParams.has("version")
				? problem(404, "/problems/version-not-found", "No such version.")
				: HttpResponse.json(current),
		),
	);

	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v9` });

	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("renaming in place lands on the new name's URL", async () => {
	const sent = updateSucceeds();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });

	await renameTo("zonal-2030");

	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal-2030" }),
	).toBeVisible();
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2030",
		),
	);
	expect(sent).toEqual([
		{ ifMatch: '"v2"', name: "zonal", data: { name: "zonal-2030" } },
	]);
	expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
	expect(screen.getByText("Network renamed")).toBeVisible();
});

const DRAFTED = {
	baseVersion: "v2",
	entries: [
		{
			op: "update",
			type: "generators",
			name: "g1",
			patch: { p_nom: 20 },
			before: { p_nom: 10 },
		},
	],
	series: {},
};

const storedDraft = (name: string) =>
	storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", name));

test("renaming in place takes the network's draft to the new name, on the version it was made on", async () => {
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFTED);
	updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	expect(
		await screen.findByRole("button", {
			name: "Version 2, draft with 1 change, open versions",
		}),
	).toBeVisible();

	await renameTo("zonal-2030");

	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal-2030" }),
	).toBeVisible();
	expect(
		await screen.findByRole("button", {
			name: "Version 2, draft with 1 change, open versions",
		}),
	).toBeVisible();
	await act(() => draftsSettled());
	expect(storedDraft("zonal-2030")).toMatchObject(DRAFTED);
	expect(storedDraft("zonal")).toBeUndefined();
	expect(current.version_id).not.toBe("v2");
});

test("renaming onto a name that already holds a draft keeps both drafts where they were", async () => {
	const theirs = { ...DRAFTED, baseVersion: "v9", entries: [] };
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFTED);
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("gb", "zonal-2030"),
		theirs,
	);
	updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });

	await renameTo("zonal-2030");

	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal-2030" }),
	).toBeVisible();
	await act(() => draftsSettled());
	expect(storedDraft("zonal-2030")).toEqual(theirs);
	expect(storedDraft("zonal")).toEqual(DRAFTED);
});

test("a new network under a renamed one's old name does not show the renamed one's run", async () => {
	let renamed = false;
	server.use(
		getListRunsMockHandler(async ({ request }) => {
			const network = new URL(request.url).searchParams.get("network");
			if (renamed && network === "zonal") await delay("infinite");
			const solving = getGetRunResponseMock({
				id: "r1",
				status: "running",
				started_at: new Date().toISOString(),
				network: { project: "gb", name: network ?? "", version_id: "v2" },
			});
			return page([solving]);
		}),
	);
	updateSucceeds();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Cancel solve" });
	await renameTo("zonal-2030");
	await screen.findByRole("heading", { level: 1, name: "zonal-2030" });
	renamed = true;
	current = { ...current, name: "zonal", version_id: "v1" };

	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "gb", name: "zonal" },
		}),
	);

	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal" }),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Cancel solve" })).toBeNull();
});

test("a rename that lands after the person has left keeps them where they went", async () => {
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getUpdateNetworkMockHandler(async ({ request }) => {
			const data = await request.json();
			await answered;
			current = { ...current, ...data, version_id: "v3" };
			return current;
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");

	await userEvent.click(screen.getByRole("link", { name: "Conductor" }));
	await waitFor(() => expect(router.state.location.pathname).toBe("/"));
	await act(async () => answer());

	expect(await screen.findByText("Network renamed")).toBeVisible();
	expect(router.state.location.pathname).toBe("/");
});

test("a rename saved by moving to another tab of the network lands on that tab under the new name", async () => {
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getUpdateNetworkMockHandler(async ({ request }) => {
			const data = await request.json();
			await answered;
			current = { ...current, ...data, version_id: "v3" };
			return current;
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: NETWORK,
	});
	await userEvent.click(await screen.findByRole("button", { name: "zonal" }));
	await userEvent.type(
		screen.getByRole("textbox", { name: "Network name" }),
		"-2030",
	);

	await userEvent.click(screen.getByRole("link", { name: "Map" }));
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/map`),
	);
	await act(async () => answer());

	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2030/map",
		),
	);
	expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
});

test("a rename that lands while the person is on another tab keeps its search and hash", async () => {
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getUpdateNetworkMockHandler(async ({ request }) => {
			const data = await request.json();
			await answered;
			current = { ...current, ...data, version_id: "v3" };
			return current;
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");

	await act(() => router.navigate({ href: `${NETWORK}/map?x=1#rows` }));
	await act(async () => answer());

	await waitFor(() =>
		expect(router.state.location.href).toBe(
			"/projects/gb/networks/zonal-2030/map?x=1#rows",
		),
	);
});

test("a project that is gone draws Not found", async () => {
	server.use(
		http.get("*/projects/:project/networks", () =>
			problem(404, "/problems/project-not-found", "No such project."),
		),
	);

	await renderWithRouter({ initialLocation: NETWORK });

	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("a failed read of the network with nothing to show raises the error", async () => {
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problem(500, "/problems/internal", "The stored network cannot be read."),
		),
	);

	await act(() =>
		queryClient.resetQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	await waitFor(() =>
		expect(
			screen.queryByRole("heading", { level: 1, name: "zonal" }),
		).toBeNull(),
	);
	expect(screen.getByText(/Something went wrong/i)).toBeVisible();
});

test("an edit refused on one network does not follow the person to another", async () => {
	const other = { ...current, name: "solved", description: "Solved." };
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			params.name === "solved" ? other : current,
		),
	);
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await describeAs("Twenty zones.");
	await header().findByRole("alert");

	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "gb", name: "solved" },
		}),
	);

	expect(
		await screen.findByRole("heading", { level: 1, name: "solved" }),
	).toBeVisible();
	expect(header().queryByRole("alert")).toBeNull();
	expect(screen.queryByRole("textbox")).toBeNull();
});

test("the tab bar's Rename… opens the title for editing, and its save is guarded on the version it opened at", async () => {
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });

	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);

	const input = await screen.findByRole("textbox", { name: "Network name" });
	expect(input).toHaveValue("zonal");
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	expect(input).toHaveFocus();
	await userEvent.type(input, "-2030{Enter}");
	await waitFor(() =>
		expect(sent).toEqual([
			{ ifMatch: '"v2"', name: "zonal", data: { name: "zonal-2030" } },
		]),
	);
});

test("the tab bar's Rename… on another tab opens the Overview with its title open for editing", async () => {
	const sent = updateSucceeds();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});

	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);

	const input = await screen.findByRole("textbox", { name: "Network name" });
	expect(router.state.location.pathname).toBe(NETWORK);
	expect(input).toHaveValue("zonal");
	await waitFor(() => expect(input).toHaveFocus());
	await userEvent.type(input, "-2030{Enter}");
	await waitFor(() =>
		expect(sent).toEqual([
			{ ifMatch: '"v2"', name: "zonal", data: { name: "zonal-2030" } },
		]),
	);
});

test("Escape puts the name back and sends nothing", async () => {
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await screen.findByRole("button", { name: "zonal" }));

	await userEvent.type(
		screen.getByRole("textbox", { name: "Network name" }),
		"-x{Escape}",
	);

	expect(screen.queryByRole("textbox")).toBeNull();
	expect(
		screen.getByRole("heading", { level: 1, name: "zonal" }),
	).toBeVisible();
	expect(sent).toEqual([]);
});

test.each([
	[
		409,
		"/problems/network-exists",
		"gb already has a network named solved.",
		"A network named solved already exists in this project.",
	],
	[
		422,
		"/problems/validation-failed",
		"That name is too long.",
		"That name is too long.",
	],
	[
		501,
		"/problems/network-rename-not-supported",
		"This server cannot rename a network.",
		"This server cannot rename a network.",
	],
	[
		503,
		"/problems/storage-unavailable",
		"The server cannot write to its storage.",
		"The server cannot write to its storage.",
	],
])(
	"a rename refused with %i shows its refusal under the title and keeps the draft",
	async (status, type, detail, shown) => {
		updateRefused(status, type, detail);
		await renderWithRouter({ initialLocation: NETWORK });

		await renameTo("solved-x");

		expect(await header().findByRole("alert")).toHaveTextContent(
			shown.replace("solved", "solved-x"),
		);
		expect(screen.getByRole("textbox", { name: "Network name" })).toHaveValue(
			"solved-x",
		);
	},
);

test.each([
	[409, "/problems/version-conflict"],
	[412, "/problems/precondition-failed"],
])(
	"a rename refused with %i says the network changed and offers Reload",
	async (status, type) => {
		updateRefused(status, type, "Stale.");
		await renderWithRouter({ initialLocation: NETWORK });

		await renameTo("zonal-2030");

		const alert = await header().findByRole("alert");
		expect(alert).toHaveTextContent("zonal changed since you opened it.");
		expect(within(alert).getByRole("button", { name: "Reload" })).toBeVisible();
		expect(screen.getByRole("textbox", { name: "Network name" })).toHaveValue(
			"zonal-2030",
		);
	},
);

test("Reload reads the network again, and the next save is guarded on the version it read", async () => {
	const refused = updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");
	const alert = await header().findByRole("alert");
	current = { ...current, version_id: "v7" };
	const sent = updateSucceeds();

	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));
	await waitFor(() => expect(header().queryByRole("alert")).toBeNull());
	await userEvent.type(
		screen.getByRole("textbox", { name: "Network name" }),
		"{Enter}",
	);

	expect(refused).toHaveLength(1);
	await waitFor(() =>
		expect(sent).toEqual([
			{ ifMatch: '"v7"', name: "zonal", data: { name: "zonal-2030" } },
		]),
	);
});

test("Reload keeps the draft and shows what the name now reads beside it", async () => {
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");
	const alert = await header().findByRole("alert");
	current = { ...current, version_id: "v7" };

	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));

	expect(await header().findByText("Now reads: zonal")).toBeVisible();
	expect(screen.getByRole("textbox", { name: "Network name" })).toHaveValue(
		"zonal-2030",
	);
});

test("Reload keeps the description's draft and shows what it now reads beside it", async () => {
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });
	await describeAs("Twenty zones.");
	const alert = await header().findByRole("alert");
	current = {
		...current,
		version_id: "v7",
		description: "Twenty zones, redrawn.",
	};
	const sent = updateSucceeds();

	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));

	expect(
		await header().findByText("Now reads: Twenty zones, redrawn."),
	).toBeVisible();
	const input = screen.getByRole("textbox", { name: "Description" });
	expect(input).toHaveValue("Twenty zones.");
	await userEvent.type(input, "{Enter}");
	await waitFor(() =>
		expect(sent).toEqual([
			{
				ifMatch: '"v7"',
				name: "zonal",
				data: { description: "Twenty zones." },
			},
		]),
	);
	await waitFor(() => expect(header().queryByText(/^Now reads:/)).toBeNull());
});

test("the rename hint shows only while the title is being edited", async () => {
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	expect(header().queryByText("Enter to save · Esc to cancel")).toBeNull();

	await userEvent.click(screen.getByRole("button", { name: "zonal" }));

	expect(header().getByText("Enter to save · Esc to cancel")).toBeVisible();
	await userEvent.type(
		screen.getByRole("textbox", { name: "Network name" }),
		"{Escape}",
	);
	expect(header().queryByText("Enter to save · Esc to cancel")).toBeNull();
});

test("Reload reads the network once", async () => {
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");
	const alert = await header().findByRole("alert");
	const reads = networkReads;

	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));
	await waitFor(() => expect(header().queryByRole("alert")).toBeNull());
	await new Promise((resolve) => setTimeout(resolve, 50));

	expect(networkReads - reads).toBe(1);
});

test.each([
	["succeeds", () => HttpResponse.json({ ...current, version_id: "v7" })],
	[
		"fails",
		() =>
			problem(
				503,
				"/problems/storage-unavailable",
				"The server cannot read its storage.",
			),
	],
])(
	"a Reload that %s after its edit was cancelled leaves the reopened edit alone",
	async (_, answer) => {
		updateRefused(412, "/problems/precondition-failed", "Stale.");
		await renderWithRouter({ initialLocation: NETWORK });
		await renameTo("zonal-2030");
		const alert = await header().findByRole("alert");
		let release = () => {};
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		let answered = false;
		server.use(
			http.get(`*${NETWORK}`, async () => {
				await released;
				answered = true;
				return answer();
			}),
		);
		await userEvent.click(
			within(alert).getByRole("button", { name: "Reload" }),
		);
		await userEvent.type(
			screen.getByRole("textbox", { name: "Network name" }),
			"{Escape}",
		);
		await userEvent.click(screen.getByRole("button", { name: "zonal" }));
		const input = screen.getByRole("textbox", { name: "Network name" });
		await userEvent.type(input, "-x");
		const sent = updateSucceeds();

		await act(async () => release());
		await waitFor(() => expect(answered).toBe(true));
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(header().queryByRole("alert")).toBeNull();
		expect(input).toHaveFocus();
		await userEvent.type(input, "{Enter}");
		await waitFor(() =>
			expect(sent).toEqual([
				{ ifMatch: '"v2"', name: "zonal", data: { name: "zonal-x" } },
			]),
		);
	},
);

test("a name another network holds is refused as it is typed, and Enter sends nothing", async () => {
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });

	await renameTo("Solved");

	expect(await header().findByRole("alert")).toHaveTextContent(
		"A network named Solved already exists in this project.",
	);
	expect(screen.getByRole("textbox", { name: "Network name" })).toHaveValue(
		"Solved",
	);
	expect(sent).toEqual([]);
});

test("a name a network cannot take is refused as it is typed", async () => {
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await screen.findByRole("button", { name: "zonal" }));

	await userEvent.type(
		screen.getByRole("textbox", { name: "Network name" }),
		"/x",
	);

	expect(await header().findByRole("alert")).toHaveTextContent(
		"A name cannot contain /, ? or #",
	);
});

test("a new description is saved on the version it was opened at, and still shown once the network is read again", async () => {
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	const reads = networkReads;

	await describeAs("Twenty zones, one day.");

	await waitFor(() => expect(networkReads).toBeGreaterThan(reads));
	await waitFor(() =>
		expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull(),
	);
	expect(header().getByText("Twenty zones, one day.")).toBeVisible();
	expect(sent).toEqual([
		{
			ifMatch: '"v2"',
			name: "zonal",
			data: { description: "Twenty zones, one day." },
		},
	]);
});

test("a rename straight after a description is guarded on the version the description saved", async () => {
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Great Britain in 20 zones." }),
	);
	const description = screen.getByRole("textbox", { name: "Description" });
	await userEvent.clear(description);
	await userEvent.type(description, "Twenty zones.");

	await userEvent.click(screen.getByRole("button", { name: "zonal" }));
	await waitFor(() => expect(sent).toHaveLength(1));
	await waitFor(() =>
		expect(header().getByText("Twenty zones.")).toBeVisible(),
	);
	const input = screen.getByRole("textbox", { name: "Network name" });
	await userEvent.clear(input);
	await userEvent.type(input, "zonal-2030{Enter}");

	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent).toEqual([
		{ ifMatch: '"v2"', name: "zonal", data: { description: "Twenty zones." } },
		{ ifMatch: '"v3"', name: "zonal", data: { name: "zonal-2030" } },
	]);
});

test("a description opened while a rename is saved keeps its draft, and is guarded on the version the rename saved", async () => {
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	const sent: Sent[] = [];
	server.use(
		getUpdateNetworkMockHandler(async ({ request, params }) => {
			const data = await request.json();
			sent.push({
				ifMatch: request.headers.get("If-Match"),
				name: String(params.name),
				data,
			});
			if (sent.length === 1) await answered;
			current = { ...current, ...data, version_id: `v${sent.length + 2}` };
			return current;
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await screen.findByRole("button", { name: "zonal" }));
	const name = screen.getByRole("textbox", { name: "Network name" });
	await userEvent.clear(name);
	await userEvent.type(name, "zonal-2030");

	await userEvent.click(
		screen.getByRole("button", { name: "Great Britain in 20 zones." }),
	);
	const description = screen.getByRole("textbox", { name: "Description" });
	await userEvent.clear(description);
	await userEvent.type(description, "Twenty zones.");
	await act(async () => answer());
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2030",
		),
	);
	await screen.findByRole("heading", { level: 1, name: "zonal-2030" });

	const kept = screen.getByRole("textbox", { name: "Description" });
	expect(kept).toHaveValue("Twenty zones.");
	await userEvent.type(kept, "{Enter}");
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent).toEqual([
		{ ifMatch: '"v2"', name: "zonal", data: { name: "zonal-2030" } },
		{
			ifMatch: '"v3"',
			name: "zonal-2030",
			data: { description: "Twenty zones." },
		},
	]);
});

test("Shift+Enter starts a new line in the description", async () => {
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Great Britain in 20 zones." }),
	);
	const input = screen.getByRole("textbox", { name: "Description" });

	await userEvent.type(input, "{Shift>}{Enter}{/Shift}Second line");

	expect(input).toHaveValue("Great Britain in 20 zones.\nSecond line");
	expect(sent).toEqual([]);
});

test("a description saved over a stale version says the network changed, offers Reload and keeps the draft", async () => {
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });

	await describeAs("Twenty zones.");

	const alert = await header().findByRole("alert");
	expect(alert).toHaveTextContent("zonal changed since you opened it.");
	expect(within(alert).getByRole("button", { name: "Reload" })).toBeVisible();
	expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue(
		"Twenty zones.",
	);
});

test("a description refused for another reason shows the server's detail", async () => {
	updateRefused(
		503,
		"/problems/storage-unavailable",
		"The server cannot write to its storage.",
	);
	await renderWithRouter({ initialLocation: NETWORK });

	await describeAs("Twenty zones.");

	expect(await header().findByRole("alert")).toHaveTextContent(
		"The server cannot write to its storage.",
	);
});

test("typing in the description clears its refusal", async () => {
	updateRefused(
		503,
		"/problems/storage-unavailable",
		"The server cannot write to its storage.",
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await describeAs("Twenty zones.");
	await header().findByRole("alert");

	await userEvent.type(
		screen.getByRole("textbox", { name: "Description" }),
		"!",
	);

	expect(header().queryByRole("alert")).toBeNull();
});

test("a description save refreshes the network and its versions, not another project's networks", async () => {
	updateSucceeds();
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	await queryClient.fetchQuery(
		getListNetworkVersionsQueryOptions("gb", "zonal"),
	);
	await queryClient.fetchQuery(getListNetworksQueryOptions("wales"));
	const reads = networkReads;
	const versions = () =>
		queryClient.getQueryState(getListNetworkVersionsQueryKey("gb", "zonal"));
	const versionReads = versions()?.dataUpdateCount ?? 0;

	await describeAs("Twenty zones, one day.");

	await waitFor(() => expect(networkReads).toBeGreaterThan(reads));
	await waitFor(() =>
		expect(
			versions()?.isInvalidated ||
				(versions()?.dataUpdateCount ?? 0) > versionReads,
		).toBe(true),
	);
	expect(
		queryClient.getQueryState(getListNetworksQueryKey("wales"))?.isInvalidated,
	).toBe(false);
});

async function withTallText(run: () => Promise<void>) {
	const tall = Object.getOwnPropertyDescriptor(
		HTMLElement.prototype,
		"scrollHeight",
	);
	Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
		configurable: true,
		get() {
			return 120;
		},
	});
	try {
		await run();
	} finally {
		if (tall)
			Object.defineProperty(HTMLElement.prototype, "scrollHeight", tall);
		else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
	}
}

test.each([
	["the current version", NETWORK],
	["an earlier version", `${NETWORK}/versions/v1`],
])("on %s a description longer than two lines folds behind More", (_, path) =>
	withTallText(async () => {
		await renderWithRouter({ initialLocation: path });

		await userEvent.click(
			await header().findByRole("button", { name: "More" }),
		);

		expect(header().getByRole("button", { name: "Less" })).toBeVisible();
	}),
);

test("More is hidden while the description is being edited", () =>
	withTallText(async () => {
		await renderWithRouter({ initialLocation: NETWORK });
		await header().findByRole("button", { name: "More" });

		await userEvent.click(
			screen.getByRole("button", { name: "Great Britain in 20 zones." }),
		);

		expect(screen.getByRole("textbox", { name: "Description" })).toBeVisible();
		expect(header().queryByRole("button", { name: "More" })).toBeNull();
	}));

test("a description that fits in two lines offers no More", async () => {
	await renderWithRouter({ initialLocation: NETWORK });

	expect(
		await screen.findByRole("button", { name: "Great Britain in 20 zones." }),
	).toBeVisible();
	expect(header().queryByRole("button", { name: "More" })).toBeNull();
});

test("a network deleted elsewhere draws Not found when its Overview reads it again", async () => {
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problem(404, "/problems/network-not-found", "No such network."),
		),
	);

	await act(() => queryClient.invalidateQueries());

	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("Reload that finds the network gone draws Not found", async () => {
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");
	const alert = await header().findByRole("alert");
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problem(404, "/problems/network-not-found", "No such network."),
		),
	);

	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));

	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("Reload that fails shows the problem's detail under the field, and still offers Reload", async () => {
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");
	const alert = await header().findByRole("alert");
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problem(
				503,
				"/problems/storage-unavailable",
				"The server cannot read its storage.",
			),
		),
	);

	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));

	await waitFor(() =>
		expect(header().getByRole("alert")).toHaveTextContent(
			"The server cannot read its storage.",
		),
	);
	expect(
		within(header().getByRole("alert")).getByRole("button", { name: "Reload" }),
	).toBeVisible();
	expect(screen.getByRole("textbox", { name: "Network name" })).toHaveValue(
		"zonal-2030",
	);
});

async function confirmDelete() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete zonal?" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
}

test("Delete confirms, goes Home, then deletes the network", async () => {
	let path: string | undefined;
	let deleted = false;
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			path = router.state.location.pathname;
			deleted = params.name === "zonal";
			summaries = [summary("solved")];
		}),
	);

	await confirmDelete();

	expect(await screen.findByText("Deleted zonal")).toBeVisible();
	expect(router.state.location.pathname).toBe("/");
	expect(path).toBe("/");
	expect(deleted).toBe(true);
});

test("a network reopened while its delete is in flight draws Not found once the delete lands", async () => {
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let gone = false;
	server.use(
		getDeleteNetworkMockHandler(async () => {
			await answered;
			gone = true;
		}),
		http.get("*/projects/:project/networks/:name", () =>
			gone
				? problem(404, "/problems/network-not-found", "No such network.")
				: HttpResponse.json(current),
		),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await confirmDelete();
	await waitFor(() => expect(router.state.location.pathname).toBe("/"));
	await act(() => router.navigate({ href: NETWORK }));
	await screen.findByRole("heading", { level: 1, name: "zonal" });

	await act(async () => answer());

	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("Delete… is disabled while a rename is being saved", async () => {
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getUpdateNetworkMockHandler(async ({ request }) => {
			const data = await request.json();
			await answered;
			current = { ...current, ...data, version_id: "v3" };
			return current;
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");

	await userEvent.click(screen.getByRole("button", { name: "Network menu" }));

	expect(
		await screen.findByRole("menuitem", { name: "Delete…" }),
	).toHaveAttribute("aria-disabled", "true");
	await act(async () => answer());
});

test("a delete answered 404 counts as deleted", async () => {
	server.use(
		http.delete(`*${NETWORK}`, () =>
			problem(404, "/problems/network-not-found", "No such network."),
		),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	await confirmDelete();

	expect(await screen.findByText("Deleted zonal")).toBeVisible();
});

test("a delete answered 503 says it could not delete, and Home lists the network again", async () => {
	let readsAtDelete = 0;
	server.use(
		http.delete(`*${NETWORK}`, async () => {
			await waitFor(() => expect(allNetworkReads).toBeGreaterThan(0));
			readsAtDelete = allNetworkReads;
			return problem(
				503,
				"/problems/storage-unavailable",
				"The server cannot write to its storage.",
			);
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });

	await confirmDelete();

	expect(await screen.findByText("Could not delete zonal")).toBeVisible();
	expect(
		screen.getByText("The server cannot write to its storage."),
	).toBeVisible();
	expect(router.state.location.pathname).toBe("/");
	await waitFor(() => expect(allNetworkReads).toBeGreaterThan(readsAtDelete));
	expect(
		await within(
			await screen.findByRole("region", { name: "Networks" }),
		).findByRole("link", { name: "zonal" }),
	).toBeVisible();
	expect(screen.queryByText("Deleted zonal")).toBeNull();
});

test("Move to project… is disabled until it exists", async () => {
	await renderWithRouter({ initialLocation: NETWORK });

	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);

	const item = await screen.findByRole("menuitem", {
		name: /^Move to project…/,
	});
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(within(item).getByText("Coming soon")).toBeVisible();
});

async function tabBarMakeACopy() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Make a copy…" }),
	);
	return within(await screen.findByRole("dialog", { name: "Make a copy" }));
}

test("the tab bar's Make a copy… copies the current version", async () => {
	await renderWithRouter({ initialLocation: NETWORK });

	const dialog = await tabBarMakeACopy();

	expect(await dialog.findByLabelText("From version")).toHaveTextContent(
		"v2 · Current · Edit 2",
	);
});

test("the tab bar's Make a copy… on an earlier version copies that version", async () => {
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });

	const dialog = await tabBarMakeACopy();

	expect(await dialog.findByLabelText("From version")).toHaveTextContent(
		"v1 · Edit 1",
	);
});

test("the tab bar's menu on an earlier version offers Make a copy… and Export netCDF only", async () => {
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });

	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);

	const menu = within(await screen.findByRole("menu"));
	expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(
		["Make a copy…", "Export netCDF"],
	);
});
