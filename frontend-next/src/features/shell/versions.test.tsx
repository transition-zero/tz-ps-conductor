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
import { beforeEach, expect, test } from "vitest";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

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
	});
}

beforeEach(() => {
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
		name: /^Version \d+/,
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
	versions = Array.from({ length: 11 }, (_, i) => version(i + 1, `Edit ${i}`));
	await renderWithRouter({ initialLocation: NETWORK });

	const menu = await openMenu();
	await menu.findByRole("menuitem", { name: /v10/ });

	expect(itemTexts(menu)).toEqual([
		"v11Edit 10",
		...[10, 9, 8, 7, 6, 5, 4, 3].map((n) => `v${n}Edit ${n - 1}`),
		"Open History",
		"Make a copy…",
	]);
});

test("Filter versions keeps the recent versions whose number or title match", async () => {
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();
	await menu.findByRole("menuitem", { name: /Initial version/ });

	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter versions" }),
		"co₂ CAP",
	);

	expect(itemTexts(menu)).toEqual([
		"v5CO₂ cap 10,000 t",
		"v4CO₂ cap 2,000 t",
		"v2CO₂ cap 14,000 t",
		"Open History",
		"Make a copy…",
	]);
});

test("the version list is read only once the badge's menu opens", async () => {
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByText("V5");
	expect(versionReads).toBe(0);

	const menu = await openMenu();

	expect(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	).toBeVisible();
	expect(versionReads).toBeGreaterThan(0);
});

test("a filter no recent version matches keeps the current version and says so", async () => {
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();
	await menu.findByRole("menuitem", { name: /Initial version/ });

	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter versions" }),
		"hydro",
	);

	expect(await menu.findByText("No versions match “hydro”")).toBeVisible();
	expect(itemTexts(menu)).toEqual([
		"v5CO₂ cap 10,000 t",
		"Open History",
		"Make a copy…",
	]);
});

test("a filter only the current version matches lists it and no message", async () => {
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();
	await menu.findByRole("menuitem", { name: /Initial version/ });

	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter versions" }),
		"v5",
	);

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
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}${from}`,
	});
	const menu = await openMenu();

	await userEvent.click(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	);

	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}${to}`),
	);
});

test("picking v1 in the badge menu opens it read-only with Restore in the row", async () => {
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();

	await userEvent.click(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	);

	expect(await screen.findByText("V1 · Initial version")).toBeVisible();
	expect(router.state.location.pathname).toBe(`${NETWORK}/versions/id1`);
	expect(
		screen.getByRole("button", { name: "Restore this version…" }),
	).toBeVisible();
});

test("on an earlier version the badge shows the lock and the version's title, in full in its title", async () => {
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id3` });

	expect(await screen.findByText("V3 · Cheaper batteries")).toBeVisible();
	expect(badge().querySelector("svg.lucide-lock")).not.toBeNull();
	expect(badge()).toHaveAttribute("title", "Cheaper batteries");
});

test("on an untitled earlier version the badge reads its number alone", async () => {
	versions = versions.map((each) =>
		each.version_id === "id3" ? { ...each, title: "" } : each,
	);

	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id3` });

	expect(await screen.findByText("V3")).toBeVisible();
	expect(badge().querySelector("svg.lucide-lock")).not.toBeNull();
	expect(badge()).not.toHaveAttribute("title");
});

test("on an earlier version the badge's name says it is read-only", async () => {
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id3` });

	expect(
		await within(screen.getByRole("banner")).findByRole("button", {
			name: "Version 3, read-only, open versions",
		}),
	).toBeVisible();
});

test("on the current version the badge reads its number, unlocked, with its usual name", async () => {
	await renderWithRouter({ initialLocation: NETWORK });

	expect(await screen.findByText("V5")).toBeVisible();
	expect(badge()).toHaveAccessibleName("Version 5, open versions");
	expect(badge().querySelector("svg.lucide-lock")).toBeNull();
	expect(badge()).not.toHaveAttribute("title");
});

test("Make a copy… opens the copy dialog for this network", async () => {
	server.use(
		getListProjectsMockHandler({ items: [], total: 0, limit: 200, offset: 0 }),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();

	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Make a copy…" }),
	);

	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	expect(await dialog.findByLabelText("Name")).toHaveValue("zonal · copy");
});

test("Make a copy… on an earlier version proposes the version being viewed", async () => {
	server.use(
		getListProjectsMockHandler({ items: [], total: 0, limit: 200, offset: 0 }),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1/map` });
	const menu = await openMenu();

	await userEvent.click(
		await menu.findByRole("menuitem", { name: "Make a copy…" }),
	);

	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	expect(await dialog.findByLabelText("From version")).toHaveTextContent(
		"v1 · Initial version",
	);
});

test("Restore on v1 of a network at v5 writes v6 on top of v5 and opens it", async () => {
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

	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	expect(await screen.findByText("Saved v6")).toBeVisible();
	expect(
		screen.getByText("zonal is back to how v1 was. v5 stays in History."),
	).toBeVisible();
	expect(sent).toEqual([{ ifMatch: '"id5"', title: undefined }]);
	expect(router.state.location.pathname).toBe(NETWORK);
	expect(await screen.findByText("V6")).toBeVisible();
});

test("the dialog closes as soon as the restore lands, before the network is read again", async () => {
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

	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	expect(await screen.findByText("Saved v6")).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Restore v1?" })).toBeNull(),
	);
});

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
		const ifMatches = refuseOnce(type, status);
		const dialog = await openRestore();
		const before = networkReads;

		await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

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
	refuseOnce("/problems/precondition-failed", 412);
	const dialog = await openRestore();
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));
	await dialog.findByRole("alert");

	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		screen.getByRole("button", { name: "Restore this version…" }),
	);

	expect(
		within(await screen.findByRole("dialog")).queryByRole("alert"),
	).toBeNull();
});

test("Restore waits for the current version before it can be pressed", async () => {
	server.use(
		http.get("*/projects/:project/networks/:name/versions/id5", async () => {
			await delay("infinite");
			return HttpResponse.json(versions[4]);
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1` });

	await userEvent.click(
		await screen.findByRole("button", { name: "Restore this version…" }),
	);

	const dialog = within(await screen.findByRole("dialog"));
	expect(dialog.getByRole("button", { name: "Restore" })).toBeDisabled();
	expect(dialog.queryByText(/on top of/)).toBeNull();
});

test("a second click on Restore while the first is sending sends nothing", async () => {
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

	await userEvent.click(restore);
	await userEvent.click(restore);

	expect(await screen.findByText("Saved v6")).toBeVisible();
	expect(sent).toHaveLength(1);
});

test("any other refusal keeps the dialog open with the server's detail", async () => {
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

	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The store is offline.",
	);
	expect(screen.getByRole("dialog")).toBeVisible();
});

test("with network_history unavailable there is no History tab, version list or Restore", async () => {
	server.use(capabilities(false));

	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1` });
	const menu = await openMenu();

	expect(badge()).toHaveTextContent(/^V1$/);
	expect(itemTexts(menu)).toEqual(["Make a copy…"]);
	expect(
		within(screen.getByRole("navigation", { name: "Network" }))
			.getAllByRole("link")
			.map((link) => link.textContent),
	).toEqual(["Overview", "Map", "Components", "Visualisation"]);
	expect(
		screen.queryByRole("button", { name: "Restore this version…" }),
	).toBeNull();
});

test("while the capability read is pending the History tab, version list and Restore show", async () => {
	server.use(
		getGetCapabilitiesMockHandler(async () => {
			await delay("infinite");
			throw new Error("unreachable");
		}),
	);

	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1` });
	const menu = await openMenu();

	expect(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	).toBeVisible();
	expect(screen.getByRole("link", { name: "History" })).toBeVisible();
	expect(
		screen.getByRole("button", { name: "Restore this version…" }),
	).toBeVisible();
});
