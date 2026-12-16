import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getListNetworkVersionsMockHandler,
	getRestoreNetworkVersionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { handoverRefusal } from "@/features/drafts/draft-lock";
import { takeOverElsewhere } from "@/test/other-tabs";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { anotherTab, holdElsewhere } from "@/test/web-locks";

const NETWORK = "/projects/gb/networks/zonal";
const TITLES = [
	"Initial version",
	"CO₂ cap 14,000 t",
	"Cheaper batteries",
	"CO₂ cap 2,000 t",
	"CO₂ cap 10,000 t",
];

let versions: NetworkVersion[];
let versionReads: number;
let networkReads: number;

function version(number: number, title: string): NetworkVersion {
	return {
		version_id: `id${number}`,
		version_number: number,
		title,
		created_at: "2026-11-01T00:00:00Z",
	};
}

function capabilities(networkHistory: boolean) {
	const capability = {
		is_available: networkHistory,
		reason: networkHistory ? "configured" : "storage-keeps-no-measures",
		detail: "",
	} as const;
	return getGetCapabilitiesMockHandler({
		network_history: capability,
		run_measures: capability,
		network_files: { ...capability, formats: [] },
		workflow_runs: capability,
		mcp_server: { ...capability, allows_deletes: false },
	});
}

beforeEach(() => {
	overviewReads();
	versions = TITLES.map((title, index) => version(index + 1, title));
	versionReads = 0;
	networkReads = 0;
	server.use(
		getGetNetworkMockHandler(({ params }) => {
			networkReads += 1;
			return getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
				framework: "PyPSA",
				version_id: versions.at(-1)?.version_id,
			});
		}),
		getGetNetworkVersionMockHandler(
			({ params }) =>
				versions.find(
					(v) => v.version_id === params.versionId,
				) as NetworkVersion,
		),
		getListNetworkVersionsMockHandler(() => {
			versionReads += 1;
			return { items: versions };
		}),
		capabilities(true),
	);
});

function badge() {
	return within(screen.getByRole("banner")).getByRole("button", {
		name: /open versions$/,
	});
}

async function openMenu() {
	await screen.findByText(/^V\d/);
	await userEvent.click(badge());
	return within(await screen.findByRole("menu"));
}

function itemTexts(menu: ReturnType<typeof within>) {
	return menu
		.getAllByRole("menuitem")
		.map((item: HTMLElement) => item.textContent);
}

// Each restore adds the next version, titled as the server titles one the request
// leaves untitled. Returns what each request sent.
function restoreSucceeds() {
	const sent: { ifMatch: string | null; title?: string }[] = [];
	server.use(
		getRestoreNetworkVersionMockHandler(async ({ request, params }) => {
			const { title } = await request.json();
			sent.push({ ifMatch: request.headers.get("If-Match"), title });
			const restored = versions.find((v) => v.version_id === params.versionId);
			versions = [
				...versions,
				version(
					versions.length + 1,
					title ?? `Restore v${restored?.version_number}: ${restored?.title}`,
				),
			];
			return versions.at(-1) as NetworkVersion;
		}),
	);
	return sent;
}

test("the badge's menu lists the current version, then the 8 newest others newest first", async () => {
	// Arrange
	versions = Array.from({ length: 11 }, (_, i) => version(i + 1, `Edit ${i}`));
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	const menu = await openMenu();
	await menu.findByRole("menuitem", { name: /v10/ });

	// Assert
	expect(itemTexts(menu)).toEqual([
		"v11Edit 10",
		...[10, 9, 8, 7, 6, 5, 4, 3].map((n) => `v${n}Edit ${n - 1}`),
		"Open History",
		"Make a copy…",
	]);
});

test("Filter versions keeps the recent versions whose number or title match", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();
	await menu.findByRole("menuitem", { name: /Initial version/ });

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter versions" }),
		"co₂ CAP",
	);

	// Assert
	expect(itemTexts(menu)).toEqual([
		"v5CO₂ cap 10,000 t",
		"v4CO₂ cap 2,000 t",
		"v2CO₂ cap 14,000 t",
		"Open History",
		"Make a copy…",
	]);
});

test("the version list is read only once the badge's menu opens", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByText("V5 · CO₂ cap 10,000 t");
	expect(versionReads).toBe(0);

	// Act
	const menu = await openMenu();

	// Assert
	expect(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	).toBeVisible();
	expect(versionReads).toBeGreaterThan(0);
});

test("a filter no recent version matches keeps the current version and says so", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();
	await menu.findByRole("menuitem", { name: /Initial version/ });

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter versions" }),
		"hydro",
	);

	// Assert
	expect(await menu.findByText("No versions match “hydro”")).toBeVisible();
	expect(itemTexts(menu)).toEqual([
		"v5CO₂ cap 10,000 t",
		"Open History",
		"Make a copy…",
	]);
});

test("a filter only the current version matches lists it and no message", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();
	await menu.findByRole("menuitem", { name: /Initial version/ });

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter versions" }),
		"v5",
	);

	// Assert
	await waitFor(() =>
		expect(itemTexts(menu)).toEqual([
			"v5CO₂ cap 10,000 t",
			"Open History",
			"Make a copy…",
		]),
	);
	expect(menu.queryByText(/No versions match/)).toBeNull();
});

test.each([
	["/map", "/versions/id1/map"],
	["/versions", "/versions/id1"],
])("picking v1 from %s opens %s", async (from, to) => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}${from}`,
	});
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}${to}`),
	);
});

test("picking v1 in the badge menu opens it read-only with Restore in the row", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	);

	// Assert
	expect(await screen.findByText("V1 · Initial version")).toBeVisible();
	expect(router.state.location.pathname).toBe(`${NETWORK}/versions/id1`);
	expect(
		screen.getByRole("button", { name: "Restore this version…" }),
	).toBeVisible();
});

test("on an earlier version the badge shows the lock and the version's title, in full in its title", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id3` });

	// Assert
	expect(await screen.findByText("V3 · Cheaper batteries")).toBeVisible();
	expect(badge().querySelector("svg.lucide-lock")).not.toBeNull();
	expect(badge()).toHaveAttribute("title", "Cheaper batteries");
});

test("on an untitled earlier version the badge reads its number alone", async () => {
	// Arrange
	versions = versions.map((each) =>
		each.version_id === "id3" ? { ...each, title: "" } : each,
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id3` });

	// Assert
	expect(await screen.findByText("V3")).toBeVisible();
	expect(badge().querySelector("svg.lucide-lock")).not.toBeNull();
	expect(badge()).not.toHaveAttribute("title");
});

test("on an earlier version the badge's name says it is read-only", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id3` });

	// Assert
	expect(
		await within(screen.getByRole("banner")).findByRole("button", {
			name: /^V3\b.*, read-only, open versions$/,
		}),
	).toBeVisible();
});

test("on the current version the badge reads its number and save message, unlocked", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await screen.findByText("V5 · CO₂ cap 10,000 t")).toBeVisible();
	expect(badge()).toHaveAccessibleName("V5 · CO₂ cap 10,000 t, open versions");
	expect(badge().querySelector("svg.lucide-lock")).toBeNull();
	expect(badge()).toHaveAttribute("title", "CO₂ cap 10,000 t");
});

test("Make a copy… opens the copy dialog for this network", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler({ items: [], total: 0, limit: 200, offset: 0 }),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Make a copy…" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	expect(await dialog.findByLabelText("Name")).toHaveValue("zonal · copy");
});

test("Make a copy… on an earlier version proposes the version being viewed", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler({ items: [], total: 0, limit: 200, offset: 0 }),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1/map` });
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Make a copy…" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	expect(await dialog.findByLabelText("From version")).toHaveTextContent(
		"v1 · Initial version",
	);
});

test("Restore on v1 of a network at v5 writes v6 on top of v5 and opens it", async () => {
	// Arrange
	const sent = restoreSucceeds();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/id1/map`,
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore this version…" }),
	);
	const dialog = within(await screen.findByRole("dialog"));
	expect(
		dialog.getByText(
			"v1 is saved as a new version on top of v5. v5 stays in History.",
		),
	).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	// Assert
	expect(await screen.findByText("Saved v6")).toBeVisible();
	expect(
		screen.getByText("zonal is back to how v1 was. v5 stays in History."),
	).toBeVisible();
	expect(sent).toEqual([{ ifMatch: '"id5"', title: undefined }]);
	expect(router.state.location.pathname).toBe(NETWORK);
	expect(
		await screen.findByText("V6 · Restore v1: Initial version"),
	).toBeVisible();
});

test("a reader that opens an earlier version cannot restore it, and is offered Take over", async () => {
	// Arrange
	holdElsewhere("conductor.draft/gb/zonal");
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Editing in another tab");
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	);

	// Assert
	expect(
		await screen.findByRole("button", { name: "Restore this version…" }),
	).toBeDisabled();
	expect(screen.getByRole("button", { name: "Take over" })).toBeVisible();
});

test("Restore confirmed while another tab takes the network over is not sent, and its dialog closes once it has", async () => {
	// Arrange
	const sent = restoreSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();
	await userEvent.click(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore this version…" }),
	);
	const dialog = within(await screen.findByRole("dialog"));
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Restore" })).toBeEnabled(),
	);
	const finish = takeOverElsewhere("gb", "zonal");
	await waitFor(() =>
		expect(handoverRefusal("gb", "zonal")).toBe(
			"Another tab is taking over editing.",
		),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	// Assert
	expect(
		await screen.findByText("Another tab is taking over editing."),
	).toBeVisible();
	finish();
	expect(
		await screen.findByRole("button", { name: "Take over" }),
	).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Restore v1?" })).toBeNull(),
	);
	expect(sent).toEqual([]);
});

test("a restore from a tab opened on an earlier version, while another tab has the network open, is not sent, and says so", async () => {
	// Arrange
	const sent = restoreSucceeds();
	holdElsewhere("conductor.draft/gb/zonal");
	const dialog = await openRestore();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	// Assert
	expect(await dialog.findByText("Another tab has zonal open.")).toBeVisible();
	expect(sent).toEqual([]);
});

test("a restore from a tab opened on an earlier version holds the network's lock while it is sent", async () => {
	// Arrange
	let heldWhenSent: boolean | undefined;
	server.use(
		getRestoreNetworkVersionMockHandler(async () => {
			heldWhenSent = ((await navigator.locks.query()).held ?? []).some(
				(each) => each.name === "conductor.draft/gb/zonal",
			);
			versions = [...versions, version(versions.length + 1, "Restored")];
			return versions.at(-1) as NetworkVersion;
		}),
	);
	const dialog = await openRestore();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	// Assert
	expect(await screen.findByText("Saved v6")).toBeVisible();
	expect(heldWhenSent).toBe(true);
});

test("a restore tells the network's other tabs a version was saved", async () => {
	// Arrange
	restoreSucceeds();
	const heard: unknown[] = [];
	const channel = new BroadcastChannel("conductor.drafts");
	channel.onmessage = ({ data }) => heard.push(data);
	onTestFinished(() => channel.close());
	const dialog = await openRestore();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	// Assert
	await waitFor(() =>
		expect(heard).toContainEqual({ kind: "saved", key: "gb/zonal" }),
	);
});

test("a Restore opened on v1 closes when Back moves to v2, and restores nothing", async () => {
	// Arrange
	const sent = restoreSucceeds();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/id2`,
	});
	await screen.findByText(/^V2/);
	await act(async () => router.navigate({ href: `${NETWORK}/versions/id1` }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore this version…" }),
	);
	await screen.findByRole("dialog", { name: "Restore v1?" });

	// Act
	await act(async () => router.history.back());
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/versions/id2`),
	);
	const open = screen.queryByRole("dialog", { name: /^Restore v/ });
	if (open !== null) {
		const restore = within(open).getByRole("button", { name: "Restore" });
		await waitFor(() => expect(restore).toBeEnabled());
		await userEvent.click(restore);
	}

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Restore v/ })).toBeNull(),
	);
	expect(sent).toEqual([]);
});

test("the dialog closes as soon as the restore lands, before the network is read again", async () => {
	// Arrange
	const sent = restoreSucceeds();
	server.use(
		getGetNetworkMockHandler(async ({ params }) => {
			if (sent.length > 0) await delay("infinite");
			return getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
				framework: "PyPSA",
				version_id: versions.at(-1)?.version_id,
			});
		}),
	);
	const dialog = await openRestore();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	// Assert
	expect(await screen.findByText("Saved v6")).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Restore v1?" })).toBeNull(),
	);
});

// The first restore is refused because someone saved v6 meanwhile; any later one
// succeeds. Returns each request's If-Match.
function refuseOnce(type: string, status: number) {
	const ifMatches: (string | null)[] = [];
	server.use(
		http.post(
			"*/projects/:project/networks/:name/versions/:versionId\\:restore",
			({ request }) => {
				ifMatches.push(request.headers.get("If-Match"));
				if (ifMatches.length > 1) {
					versions = [...versions, version(versions.length + 1, "Restored")];
					return HttpResponse.json(versions.at(-1));
				}
				versions = [...versions, version(6, "Someone else's")];
				return HttpResponse.json(
					{ type, title: "Refused", status },
					{ status },
				);
			},
		),
	);
	return ifMatches;
}

const STALE =
	"Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it.";

async function openRestore() {
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore this version…" }),
	);
	const dialog = within(await screen.findByRole("dialog"));
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Restore" })).toBeEnabled(),
	);
	return dialog;
}

test.each([
	["/problems/precondition-failed", 412],
	["/problems/version-conflict", 409],
	["about:blank", 412],
])(
	"a %s refusal keeps the dialog open with the alert and refetches the network",
	async (type, status) => {
		// Arrange
		const ifMatches = refuseOnce(type, status);
		const dialog = await openRestore();
		const before = networkReads;

		// Act
		await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

		// Assert
		expect(await dialog.findByRole("alert")).toHaveTextContent(STALE);
		expect(screen.getByRole("dialog")).toBeVisible();
		expect(networkReads).toBeGreaterThan(before);
		expect(
			await dialog.findByText(
				"v1 is saved as a new version on top of v6. v6 stays in History.",
			),
		).toBeVisible();
		await userEvent.click(dialog.getByRole("button", { name: "Restore" }));
		expect(await screen.findByText("Saved v7")).toBeVisible();
		expect(ifMatches).toEqual(['"id5"', '"id6"']);
	},
);

test("Cancel after a refusal reopens the dialog without the alert", async () => {
	// Arrange
	refuseOnce("/problems/precondition-failed", 412);
	const dialog = await openRestore();
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));
	await dialog.findByRole("alert");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		screen.getByRole("button", { name: "Restore this version…" }),
	);

	// Assert
	expect(
		within(await screen.findByRole("dialog")).queryByRole("alert"),
	).toBeNull();
});

test("Restore waits for the current version before it can be pressed", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name/versions/id5", async () => {
			await delay("infinite");
			return HttpResponse.json(versions[4]);
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1` });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore this version…" }),
	);

	// Assert
	const dialog = within(await screen.findByRole("dialog"));
	expect(dialog.getByRole("button", { name: "Restore" })).toBeDisabled();
	expect(dialog.queryByText(/on top of/)).toBeNull();
});

test("a second click on Restore while the first is sending sends nothing", async () => {
	// Arrange
	const sent = restoreSucceeds();
	server.use(
		http.post(
			"*/projects/:project/networks/:name/versions/:versionId\\:restore",
			async ({ request }) => {
				sent.push({ ifMatch: request.headers.get("If-Match") });
				await delay(300);
				versions = [...versions, version(6, "Restored")];
				return HttpResponse.json(versions.at(-1));
			},
		),
	);
	const dialog = await openRestore();
	const restore = dialog.getByRole("button", { name: "Restore" });

	// Act
	await userEvent.click(restore);
	await userEvent.click(restore);

	// Assert
	expect(await screen.findByText("Saved v6")).toBeVisible();
	expect(sent).toHaveLength(1);
});

test("any other refusal keeps the dialog open with the server's detail", async () => {
	// Arrange
	server.use(
		http.post(
			"*/projects/:project/networks/:name/versions/:versionId\\:restore",
			() =>
				HttpResponse.json(
					{
						title: "Unavailable",
						status: 503,
						detail: "The store is offline.",
					},
					{ status: 503 },
				),
		),
	);
	const dialog = await openRestore();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The store is offline.",
	);
	expect(screen.getByRole("dialog")).toBeVisible();
});

test("with network_history unavailable there is no History tab, version list or Restore", async () => {
	// Arrange
	server.use(capabilities(false));

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1` });
	const menu = await openMenu();

	// Assert
	expect(badge()).toHaveTextContent(/^V1$/);
	expect(itemTexts(menu)).toEqual(["Make a copy…"]);
	expect(
		within(screen.getByRole("navigation", { name: "Network" }))
			.getAllByRole("link")
			.map((link) => link.textContent),
	).toEqual(["Overview", "Map", "Components", "Statistics", "Visualisation"]);
	expect(
		screen.queryByRole("button", { name: "Restore this version…" }),
	).toBeNull();
});

test("on an earlier version without history the badge never takes the latest version's save message", async () => {
	// Arrange
	server.use(capabilities(false));
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("V5 · CO₂ cap 10,000 t");

	// Act
	act(() => router.history.push(`${NETWORK}/versions/id1`));

	// Assert
	await waitFor(() => expect(badge()).toHaveTextContent(/^V1$/));
	expect(badge()).not.toHaveAttribute("title");
});

test("while the capability read is pending the History tab, version list and Restore show", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(async () => {
			await delay("infinite");
			throw new Error("unreachable");
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1` });
	const menu = await openMenu();

	// Assert
	expect(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	).toBeVisible();
	expect(screen.getByRole("link", { name: "History" })).toBeVisible();
	expect(
		screen.getByRole("button", { name: "Restore this version…" }),
	).toBeVisible();
});

test("a restore sends version_restored once", async () => {
	// Arrange
	const track = startUserpilot();
	restoreSucceeds();
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/id1/map`,
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore this version…" }),
	);
	const dialog = within(await screen.findByRole("dialog"));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	// Assert
	expect(await screen.findByText("Saved v6")).toBeVisible();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(track.mock.calls).toEqual([["version_restored"]]);
});

test("a restore refused as stale sends no version_restored", async () => {
	// Arrange
	const track = startUserpilot();
	refuseOnce("/problems/precondition-failed", 412);
	const dialog = await openRestore();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	// Assert
	await dialog.findByRole("alert");
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(track).not.toHaveBeenCalled();
});

test.each([/Initial version/, "Open History"])(
	"picking %s in the badge menu sends breadcrumb_used for the version switcher",
	async (item) => {
		// Arrange
		const track = startUserpilot();
		await renderWithRouter({ initialLocation: NETWORK });
		const menu = await openMenu();

		// Act
		await userEvent.click(await menu.findByRole("menuitem", { name: item }));

		// Assert
		expect(track.mock.calls).toEqual([
			["breadcrumb_used", { part: "version_switcher" }],
		]);
	},
);

function writerElsewhere() {
	const key = "gb/zonal";
	let letGo = () => {};
	void anotherTab()
		.locks.request(
			`conductor.draft/${key}`,
			() =>
				new Promise<void>((resolve) => {
					letGo = resolve;
				}),
		)
		.catch(() => undefined);
	const channel = new BroadcastChannel("conductor.drafts");
	channel.onmessage = ({ data }) => {
		if (data?.kind !== "release" || data.key !== key) return;
		channel.postMessage({ kind: "releasing", key, id: data.id });
		channel.postMessage({ kind: "released", key, id: data.id });
		letGo();
	};
	onTestFinished(() => channel.close());
}

test("Take over in the restore bar sends draft_taken_over from the restore bar", async () => {
	// Arrange
	const track = startUserpilot();
	writerElsewhere();
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Editing in another tab");
	const menu = await openMenu();
	await userEvent.click(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	);
	await screen.findByRole("button", { name: "Restore this version…" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Take over" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("button", { name: "Restore this version…" }),
		).toBeEnabled(),
	);
	expect(
		track.mock.calls.filter(([event]) => event === "draft_taken_over"),
	).toEqual([["draft_taken_over", { from: "restore_bar" }]]);
});
