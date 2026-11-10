import { getGetCapabilitiesMockHandler } from "@tz-ps-composer/sdk/generated/capabilities/capabilities.msw";
import type { NetworkVersion } from "@tz-ps-composer/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getListNetworkVersionsMockHandler,
	getRestoreNetworkVersionMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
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
	});
}

beforeEach(() => {
	versions = TITLES.map((title, index) => version(index + 1, title));
	versionReads = 0;
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
				framework: "PyPSA",
				version_id: versions.at(-1)?.version_id,
			}),
		),
		http.get(
			"*/projects/:project/networks/:name/versions/:versionId",
			({ params }) => {
				const found = versions.find((v) => v.version_id === params.versionId);
				return found
					? HttpResponse.json(found)
					: HttpResponse.json({ status: 404 }, { status: 404 });
			},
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

test("picking v1 in the badge menu opens it read-only with Restore in the row", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: /Initial version/ }),
	);

	// Assert
	expect(await screen.findByText("V1 · Read-only")).toBeVisible();
	expect(router.state.location.pathname).toBe(`${NETWORK}/versions/id1`);
	expect(
		screen.getByRole("button", { name: "Restore this version…" }),
	).toBeVisible();
});

test("Make a copy… is disabled and says it is coming soon", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openMenu();
	const copy = await menu.findByRole("menuitem", { name: "Make a copy…" });

	// Act
	await userEvent.hover(copy.parentElement as HTMLElement);

	// Assert
	expect(copy).toHaveAttribute("aria-disabled", "true");
	await waitFor(() =>
		expect(
			document.querySelector('[data-slot="tooltip-content"]'),
		).toHaveTextContent("Coming soon"),
	);
});

test("Restore on v1 of a network at v5 writes v6 on top of v5 and opens it", async () => {
	// Arrange
	let ifMatch: string | null = null;
	server.use(
		getRestoreNetworkVersionMockHandler(({ request }) => {
			ifMatch = request.headers.get("If-Match");
			versions = [...versions, version(6, "Restore v1: Initial version")];
			return versions[5] as NetworkVersion;
		}),
	);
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
	expect(await screen.findByText("v1 restored as v6")).toBeVisible();
	expect(ifMatch).toBe('"id5"');
	expect(router.state.location.pathname).toBe(NETWORK);
	expect(await screen.findByText("V6")).toBeVisible();
});

test("a 412 keeps the dialog open with the alert and refetches the versions", async () => {
	// Arrange
	server.use(
		http.post(
			"*/projects/:project/networks/:name/versions/:versionId\\:restore",
			() =>
				HttpResponse.json(
					{
						type: "/problems/precondition-failed",
						title: "Precondition Failed",
						status: 412,
						detail: "stale",
					},
					{ status: 412 },
				),
		),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Restore this version…" }),
	);
	const dialog = within(await screen.findByRole("dialog"));
	const readsBefore = versionReads;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Restore" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it.",
	);
	expect(screen.getByRole("dialog")).toBeVisible();
	expect(versionReads).toBeGreaterThan(readsBefore);
});

test("with network_history unavailable there is no History tab, version list or Restore", async () => {
	// Arrange
	server.use(capabilities(false));

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/id1` });
	const menu = await openMenu();

	// Assert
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
