import { HotkeyManager } from "@tanstack/react-hotkeys";
import { onlineManager } from "@tanstack/react-query";
import { getGetComponentColumnsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model";
import { getListNetworksQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworkComponentTypesMockHandler,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { emptyDraft } from "@/features/drafts/draft";
import { DRAFT_STORE } from "@/features/drafts/store";
import { arrange, NETWORK } from "@/test/components";
import { storeInIndexedDb } from "@/test/indexed-db";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

// ON_MAC is read once at import; onPlatform changes the platform per test.
vi.mock("@/features/drafts/constants", async () => {
	const { detectPlatform } = await import("@tanstack/react-hotkeys");
	return {
		get ON_MAC() {
			return detectPlatform() === "mac";
		},
	};
});

const page = <T,>(items: T[]) => ({
	items,
	total: items.length,
	limit: 200,
	offset: 0,
});

const minutesAgo = (minutes: number) =>
	new Date(Date.now() - minutes * 60_000).toISOString();

const PROJECTS = [
	{ name: "GB zonal", updatedMinutesAgo: 50 },
	{ name: "vn", updatedMinutesAgo: 5 },
].map(({ name, updatedMinutesAgo }) =>
	getGetProjectResponseMock({
		name,
		network_count: 0,
		last_updated_at: minutesAgo(updatedMinutesAgo),
	}),
);

beforeEach(() => {
	overviewReads();
	server.use(
		getGetProjectMockHandler(
			({ params }) =>
				PROJECTS.find((p) => p.name === params.project) ??
				getGetProjectResponseMock({ name: String(params.project) }),
		),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(({ request }) => {
			const params = new URL(request.url).searchParams;
			const search = params.get("search")?.toLowerCase() ?? "";
			const found = PROJECTS.filter((p) =>
				p.name.toLowerCase().includes(search),
			);
			return page(
				params.get("sort") === "-last_updated_at"
					? found.sort((a, b) =>
							b.last_updated_at.localeCompare(a.last_updated_at),
						)
					: found,
			);
		}),
		getListRunsMockHandler(page([])),
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
			}),
		),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

const palette = () =>
	within(screen.getByRole("dialog", { name: "Command palette" }));

const queryPalette = () =>
	screen.queryByRole("dialog", { name: "Command palette" });

const rows = () =>
	palette()
		.getAllByRole("option")
		.map((option) => option.textContent);

const selected = () =>
	palette()
		.getAllByRole("option")
		.filter((option) => option.getAttribute("aria-selected") === "true")
		.map((option) => option.textContent);

async function openWithKeys() {
	await userEvent.keyboard("{Control>}k{/Control}");
	return palette();
}

// The hotkey manager reads the platform once, when it is made, so each platform needs
// a new one.
function onPlatform(platform: string) {
	const spy = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
	HotkeyManager.resetInstance();
	onTestFinished(() => {
		spy.mockRestore();
		HotkeyManager.resetInstance();
	});
}

test("Ctrl+K opens the palette with its box focused, offering the projects updated last, then Navigate's five entries", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });

	// Act
	const opened = await openWithKeys();

	// Assert
	expect(opened.getByRole("combobox", { name: "Search" })).toHaveFocus();
	expect(opened.getByRole("group", { name: "Navigate" })).toBeVisible();
	expect(rows()).toEqual([
		"vn",
		"GB zonal",
		"Home",
		"Projects",
		"Networks",
		"New project",
		"New network",
	]);
	expect(selected()).toEqual(["vn"]);
});

const withNoProjects = () => server.use(getListProjectsMockHandler(page([])));

test("clicking Search in the top bar opens the palette", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Search" }));

	// Assert
	expect(palette().getByRole("combobox", { name: "Search" })).toHaveFocus();
});

test("↓ to Projects, then Enter, goes to /projects and closes the palette", async () => {
	// Arrange
	withNoProjects();
	const { router } = await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();

	// Act
	await userEvent.keyboard("{ArrowDown}");

	// Assert
	expect(selected()).toEqual(["Projects"]);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
	await waitFor(() => expect(queryPalette()).toBeNull());
});

test("↑ on the first row selects the last, and ↓ on the last selects the first", async () => {
	// Arrange
	withNoProjects();
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();

	// Act
	await userEvent.keyboard("{ArrowUp}");

	// Assert
	expect(selected()).toEqual(["New network"]);

	// Act
	await userEvent.keyboard("{ArrowDown}");

	// Assert
	expect(selected()).toEqual(["Home"]);
});

test("typing zzz shows No results found., and typing net leaves Networks and New network in any case", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	const opened = await openWithKeys();
	const box = opened.getByRole("combobox", { name: "Search" });

	// Act
	await userEvent.type(box, "zzz");

	// Assert
	expect(
		await opened.findByText("No results found.", {
			selector: "[data-slot=command-empty]",
		}),
	).toBeVisible();
	expect(opened.getByRole("status")).toHaveTextContent("No results found.");
	expect(opened.queryByRole("option")).toBeNull();

	// Act
	await userEvent.clear(box);
	await userEvent.type(box, "NeT");

	// Assert
	await waitFor(() => expect(selected()).toEqual(["Networks"]));
	expect(rows()).toEqual(["Networks", "New network"]);
	expect(opened.queryByText("No results found.")).toBeNull();
});

test("with the palette open, Ctrl+K closes it; with the New project dialog open, Ctrl+K opens nothing", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();

	// Act
	await userEvent.keyboard("{Control>}k{/Control}");

	// Assert
	await waitFor(() => expect(queryPalette()).toBeNull());

	// Arrange
	await openWithKeys();
	await userEvent.click(palette().getByRole("option", { name: "New project" }));
	const dialog = await screen.findByRole("dialog", { name: "New project" });
	await waitFor(() => expect(queryPalette()).toBeNull());
	expect(dialog).toContainElement(document.activeElement as HTMLElement);

	// Act
	await userEvent.keyboard("{Control>}k{/Control}");

	// Assert
	expect(queryPalette()).toBeNull();
	expect(dialog).toBeVisible();
});

test("inside GB zonal, New network in GB zonal opens the blank New network dialog with GB zonal chosen", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects/GB%20zonal" });
	await screen.findByRole("button", { name: "Search" });
	const opened = await openWithKeys();

	// Act
	await userEvent.click(
		opened.getByRole("option", { name: "New network in GB zonal" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(dialog.getByRole("tab", { name: "Blank" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
			"GB zonal",
		),
	);
	expect(queryPalette()).toBeNull();
});

test("on Home, New network opens the blank dialog with no project chosen, so it offers the project updated last", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	const opened = await openWithKeys();

	// Act
	await userEvent.click(opened.getByRole("option", { name: "New network" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(dialog.getByRole("tab", { name: "Blank" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
			"vn",
		),
	);
});

test.each([
	["Linux x86_64", "Ctrl+K", "Control+K", "{Control>}k{/Control}"],
	["Win32", "Ctrl+K", "Control+K", "{Control>}k{/Control}"],
	["MacIntel", "⌘K", "Meta+K", "{Meta>}k{/Meta}"],
])(
	"on %s the pill's hint reads %s, it announces %s, and that key opens the palette",
	async (platform, hint, shortcut, keys) => {
		// Arrange
		onPlatform(platform);
		await renderWithRouter({ initialLocation: "/" });
		const pill = await screen.findByRole("button", { name: "Search" });

		// Act
		await userEvent.keyboard(keys);

		// Assert
		expect(pill).not.toHaveTextContent(hint);
		expect(pill.parentElement).toHaveTextContent(hint);
		expect(pill).toHaveAttribute("aria-keyshortcuts", shortcut);
		expect(palette().getByRole("combobox", { name: "Search" })).toHaveFocus();
	},
);

test("after a row has been picked, Esc on a later palette returns focus to where it was", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	const pill = await screen.findByRole("button", { name: "Search" });
	await openWithKeys();
	await userEvent.click(palette().getByRole("option", { name: "New project" }));
	const dialog = await screen.findByRole("dialog", { name: "New project" });
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	await userEvent.click(pill);
	await screen.findByRole("dialog", { name: "Command palette" });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(queryPalette()).toBeNull());
	await waitFor(() => expect(pill).toHaveFocus());
});

test("holding Ctrl+K opens the palette once rather than toggling it with each repeat", async () => {
	// Arrange
	withNoProjects();
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });

	const pill = screen.getByRole("button", { name: "Search" });
	const hold = { key: "k", code: "KeyK", ctrlKey: true };
	fireEvent.keyDown(document.body, hold);
	const box = await screen.findByRole("combobox", { name: "Search" });

	// Act
	fireEvent.keyDown(box, { ...hold, repeat: true });

	// Assert
	expect(pill).toHaveAttribute("aria-expanded", "true");
	expect(queryPalette()).not.toBeNull();
	expect(box).toHaveFocus();
	expect(selected()).toEqual(["Home"]);
});

test("Ctrl+K is taken from the browser only when the palette handles it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	const press = () =>
		fireEvent.keyDown(document.activeElement ?? document.body, {
			key: "k",
			code: "KeyK",
			ctrlKey: true,
		});

	// Act
	const opening = press();

	// Assert
	expect(opening).toBe(false);
	await screen.findByRole("dialog", { name: "Command palette" });

	// Arrange
	await userEvent.click(palette().getByRole("option", { name: "New project" }));
	const dialog = await screen.findByRole("dialog", { name: "New project" });
	await waitFor(() => expect(queryPalette()).toBeNull());
	await waitFor(() =>
		expect(dialog).toContainElement(document.activeElement as HTMLElement),
	);

	// Act
	const overDialog = press();

	// Assert
	expect(overDialog).toBe(true);
	expect(queryPalette()).toBeNull();
});

test("picking a Navigate entry that opens no dialog returns focus to the pill", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	const pill = await screen.findByRole("button", { name: "Search" });
	await userEvent.click(pill);

	// Act
	await userEvent.click(palette().getByRole("option", { name: "Home" }));

	// Assert
	await waitFor(() => expect(queryPalette()).toBeNull());
	await waitFor(() => expect(pill).toHaveFocus());
});

const summary = (
	project: string,
	name: string,
	status: NetworkSummary["status"] = "succeeded",
	latestRun: NetworkSummary["latest_run_status"] = null,
	updatedMinutesAgo = 10,
): NetworkSummary => ({
	project,
	name,
	framework: "PyPSA",
	created_at: minutesAgo(600),
	updated_at: minutesAgo(updatedMinutesAgo),
	version_id: "v1",
	status,
	latest_run_status: latestRun,
	component_counts: {},
	snapshot_count: 0,
});

function gate() {
	let release = () => {};
	const opened = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { opened, release };
}

const group = (name: string) => within(palette().getByRole("group", { name }));

const groupRows = (name: string) =>
	group(name)
		.queryAllByRole("option")
		.map((option) => option.textContent);

const groups = () =>
	palette()
		.getAllByRole("group")
		.map((each) => each.getAttribute("aria-labelledby"))
		.map((id) => (id ? document.getElementById(id)?.textContent : null));

async function openAndType(initialLocation: string, text: string) {
	const rendered = await renderWithRouter({ initialLocation });
	await screen.findByRole("button", { name: "Search" });
	const opened = await openWithKeys();
	await userEvent.type(opened.getByRole("combobox", { name: "Search" }), text);
	return rendered;
}

const spinner = () =>
	palette()
		.getByRole("combobox", { name: "Search" })
		.parentElement?.querySelector(".animate-spin") ?? null;

const placeholders = (name: string) =>
	palette()
		.getByRole("group", { name })
		.querySelectorAll("[data-slot=skeleton]:first-child").length;

function activeOption() {
	const id = palette()
		.getByRole("combobox", { name: "Search" })
		.getAttribute("aria-activedescendant");
	const option = id ? document.getElementById(id) : null;
	return option?.getAttribute("aria-selected") === "true"
		? option.textContent
		: null;
}

const dot = (option: HTMLElement) =>
	option.querySelector("[data-slot=last-solve-dot]");

test("typing 2030 on Home lists the matching networks from every project under Networks, each with its project and its dot", async () => {
	// Arrange
	const asked: URLSearchParams[] = [];
	server.use(
		getListAllNetworksMockHandler(({ request }) => {
			const params = new URL(request.url).searchParams;
			asked.push(params);
			return page(
				params.get("search") === "2030"
					? [
							summary("GB zonal", "GB zonal 2030 central"),
							summary("SciGRID-DE", "SciGRID-DE 2030", "succeeded", "running"),
							summary("India grid", "India 2030 high RE", "invalid"),
						]
					: [],
			);
		}),
	);

	// Act
	await openAndType("/", "2030");

	// Assert
	await waitFor(() =>
		expect(groupRows("Networks")).toEqual([
			"GB zonal 2030 centralResults, no runGB zonal",
			"SciGRID-DE 2030RunningSciGRID-DE",
			"India 2030 high REInvalidIndia grid",
		]),
	);
	expect(groups()).toEqual(["Networks"]);
	expect(
		asked
			.filter((params) => params.has("search"))
			.map((params) => params.toString()),
	).toEqual(["search=2030&sort=-updated_at&limit=8"]);
	const running = palette().getByRole("option", { name: /SciGRID-DE 2030/ });
	expect(dot(running)).toHaveClass("bg-warning", "motion-safe:animate-pulse");
	const invalid = palette().getByRole("option", { name: /India 2030/ });
	expect(dot(invalid)).toHaveClass("bg-destructive");
});

test("inside gb, with 9 of its networks matching wind and 2 elsewhere, In gb lists 8 and Other projects the 2, none twice", async () => {
	// Arrange
	const local = [5, 2, 9, 1, 7, 3, 8, 4, 6].map((at) =>
		getGetNetworkResponseMock({
			project: "gb",
			name: `wind ${at}`,
			status: "not_run",
			updated_at: minutesAgo(at),
		}),
	);
	const asked: URLSearchParams[] = [];
	server.use(
		getListNetworksMockHandler(
			page([
				...local,
				getGetNetworkResponseMock({ project: "gb", name: "solar" }),
			]),
		),
		getListAllNetworksMockHandler(({ request }) => {
			const params = new URL(request.url).searchParams;
			asked.push(params);
			return page([
				...local.map((each) => summary("gb", each.name)),
				summary("de", "de wind"),
				summary("vn", "vn wind"),
			]);
		}),
	);

	// Act
	await openAndType("/projects/gb", "WIND");

	// Assert
	await waitFor(() =>
		expect(groupRows("In gb")).toEqual(
			Array.from({ length: 8 }, (_, at) => `wind ${at + 1}No resultsgb`),
		),
	);
	await waitFor(() =>
		expect(groupRows("Other projects")).toEqual([
			"de windResults, no runde",
			"vn windResults, no runvn",
		]),
	);
	expect(groups()).toEqual(["In gb", "Other projects"]);
	expect(asked.at(-1)?.get("limit")).toBe("17");
});

test("typing ZONAL lists GB zonal under Projects, and Projects comes before Navigate", async () => {
	// Act
	await openAndType("/", "ZONAL");

	// Assert
	await waitFor(() => expect(groupRows("Projects")).toEqual(["GB zonal"]));
	expect(groups()).toEqual(["Projects"]);

	// Act
	await userEvent.clear(palette().getByRole("combobox", { name: "Search" }));
	await userEvent.type(
		palette().getByRole("combobox", { name: "Search" }),
		"n",
	);

	// Assert
	await waitFor(() =>
		expect(groupRows("Projects")).toEqual(["vn", "GB zonal"]),
	);
	expect(groups()).toEqual(["Projects", "Navigate"]);
});

test("with Projects answered and Networks held, Projects shows its rows, Networks placeholders, and Enter does nothing until a row is selected", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("search")) await held.opened;
			return page([]);
		}),
	);
	const { router } = await openAndType("/", "zonal");
	await waitFor(() => expect(groupRows("Projects")).toEqual(["GB zonal"]));

	// Assert
	await waitFor(() => expect(groups()).toEqual(["Networks", "Projects"]));
	expect(groupRows("Networks")).toEqual([]);
	expect(placeholders("Networks")).toBeGreaterThan(0);
	expect(selected()).toEqual([]);
	expect(activeOption()).toBeNull();
	expect(
		palette().getByRole("combobox", { name: "Search" }),
	).not.toHaveAttribute("aria-activedescendant");
	await waitFor(() => expect(spinner()).not.toBeNull());

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(queryPalette()).not.toBeNull();
	expect(router.state.location.pathname).toBe("/");

	// Act
	await userEvent.keyboard("{ArrowDown}");
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/GB zonal"),
	);
	await waitFor(() => expect(queryPalette()).toBeNull());
});

test("when a held answer arrives under the same query, the selection returns to the first row", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			if (!new URL(request.url).searchParams.has("search")) return page([]);
			await held.opened;
			return page([summary("vn", "vn base")]);
		}),
	);
	await openAndType("/", "n");
	await waitFor(() =>
		expect(groupRows("Projects")).toEqual(["vn", "GB zonal"]),
	);
	await userEvent.keyboard("{ArrowDown}{ArrowDown}");
	expect(selected()).toEqual(["GB zonal"]);
	expect(activeOption()).toBe("GB zonal");

	// Act
	held.release();

	// Assert
	await waitFor(() =>
		expect(groupRows("Networks")).toEqual(["vn baseResults, no runvn"]),
	);
	expect(selected()).toEqual(["vn baseResults, no runvn"]);
	expect(activeOption()).toBe("vn baseResults, no runvn");
});

test("typing a further character keeps the earlier rows until the new answer, and never says No results found. in between", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			const search = new URL(request.url).searchParams.get("search");
			if (search === null) return page([]);
			if (search === "2030") return page([summary("gb", "gb 2030")]);
			await held.opened;
			return page([summary("gb", "gb 2030 high")]);
		}),
	);
	await openAndType("/", "2030");
	await waitFor(() =>
		expect(groupRows("Networks")).toEqual(["gb 2030Results, no rungb"]),
	);

	// Act
	await userEvent.type(
		palette().getByRole("combobox", { name: "Search" }),
		" h",
	);
	await waitFor(() => expect(spinner()).not.toBeNull());

	// Assert
	expect(groupRows("Networks")).toEqual(["gb 2030Results, no rungb"]);
	expect(palette().queryByText("No results found.")).toBeNull();

	// Act
	held.release();

	// Assert
	await waitFor(() =>
		expect(groupRows("Networks")).toEqual(["gb 2030 highResults, no rungb"]),
	);
});

test("a 500 on networks says Search failed. Keep typing to retry. in its group while Projects and Navigate still match, and the next keystroke retries", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("search") === "ne")
				throw HttpResponse.json(
					{ type: "about:blank", title: "Boom", status: 500 },
					{ status: 500 },
				);
			return page([summary("vn", "new vn")]);
		}),
		getListProjectsMockHandler(
			page([getGetProjectResponseMock({ name: "New England" })]),
		),
	);

	// Act
	await openAndType("/", "ne");

	// Assert
	await waitFor(() =>
		expect(
			group("Networks").getByText("Search failed. Keep typing to retry."),
		).toBeVisible(),
	);
	expect(palette().getByRole("status")).toHaveTextContent(
		"Search failed. Keep typing to retry.",
	);
	await waitFor(() => expect(groupRows("Projects")).toEqual(["New England"]));
	expect(groupRows("Navigate")).toEqual([
		"Networks",
		"New project",
		"New network",
	]);
	expect(palette().queryByText("No results found.")).toBeNull();

	// Act
	await userEvent.type(
		palette().getByRole("combobox", { name: "Search" }),
		"w",
	);

	// Assert
	await waitFor(() =>
		expect(groupRows("Networks")).toEqual(["new vnResults, no runvn"]),
	);
});

test("Enter on a network, from another network's Map tab, opens its Overview", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([summary("GB zonal", "GB zonal 2030")])),
	);
	const { router } = await openAndType(
		"/projects/vn/networks/vn%20base/map",
		"2030",
	);
	await waitFor(() =>
		expect(groupRows("Other projects")).toEqual([
			"GB zonal 2030Results, no runGB zonal",
		]),
	);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/GB zonal/networks/GB zonal 2030",
		),
	);
	await waitFor(() => expect(queryPalette()).toBeNull());
});

test("after an empty answer, a further character says No results found. only once its own answer is empty too", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("search") === "zzzz")
				await held.opened;
			return page([]);
		}),
	);
	await openAndType("/", "zzz");
	await palette().findByText("No results found.", {
		selector: "[data-slot=command-empty]",
	});

	// Act
	await userEvent.type(
		palette().getByRole("combobox", { name: "Search" }),
		"z",
	);
	await waitFor(() => expect(spinner()).not.toBeNull());

	// Assert
	expect(palette().queryByText("No results found.")).toBeNull();
	expect(groups()).toEqual(["Networks"]);
	expect(placeholders("Networks")).toBeGreaterThan(0);

	// Act
	held.release();

	// Assert
	expect(
		await palette().findByText("No results found.", {
			selector: "[data-slot=command-empty]",
		}),
	).toBeVisible();
});

test("a failed search after an empty answer still says Search failed. Keep typing to retry., not No results found.", async () => {
	// Arrange
	server.use(
		getListAllNetworksMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("search") === "zzzz")
				throw HttpResponse.json(
					{ type: "about:blank", title: "Boom", status: 500 },
					{ status: 500 },
				);
			return page([]);
		}),
	);
	await openAndType("/", "zzz");
	await palette().findByText("No results found.", {
		selector: "[data-slot=command-empty]",
	});

	// Act
	await userEvent.type(
		palette().getByRole("combobox", { name: "Search" }),
		"z",
	);

	// Assert
	await waitFor(() =>
		expect(
			group("Networks").getByText("Search failed. Keep typing to retry."),
		).toBeVisible(),
	);
	expect(palette().queryByText("No results found.")).toBeNull();
});

test("a failed refetch of a search that answered empty says Search failed. Keep typing to retry., not No results found.", async () => {
	// Arrange
	let reads = 0;
	server.use(
		getListAllNetworksMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("search") !== "zzz")
				return page([]);
			reads += 1;
			if (reads > 1)
				throw HttpResponse.json(
					{ type: "about:blank", title: "Boom", status: 500 },
					{ status: 500 },
				);
			return page([]);
		}),
	);
	const { queryClient } = await openAndType("/", "zzz");
	await palette().findByText("No results found.", {
		selector: "[data-slot=command-empty]",
	});

	// Act
	await act(async () => queryClient.refetchQueries({ type: "active" }));

	// Assert
	await waitFor(() =>
		expect(
			group("Networks").getByText("Search failed. Keep typing to retry."),
		).toBeVisible(),
	);
	expect(palette().queryByText("No results found.")).toBeNull();
});

test("inside gb, a failed refetch of its networks keeps In gb's rows", async () => {
	// Arrange
	let reads = 0;
	server.use(
		getListNetworksMockHandler(() => {
			reads += 1;
			if (reads > 1)
				throw HttpResponse.json(
					{ type: "about:blank", title: "Boom", status: 500 },
					{ status: 500 },
				);
			return page([getGetNetworkResponseMock({ project: "gb", name: "wind" })]);
		}),
	);
	const { queryClient } = await openAndType("/projects/gb", "wind");
	await waitFor(() => expect(groupRows("In gb")).toHaveLength(1));

	// Act
	await act(async () => queryClient.refetchQueries({ type: "active" }));

	// Assert
	await waitFor(() => expect(reads).toBeGreaterThan(1));
	expect(groupRows("In gb")).toHaveLength(1);
	expect(
		group("In gb").queryByText("Search failed. Keep typing to retry."),
	).toBeNull();
});

const RECENT = "conductor:palette-recent";

const stored = () => JSON.parse(localStorage.getItem(RECENT) ?? "null");

function networksThatExist(gone: string[] = []) {
	return getGetNetworkMockHandler(({ params }) => {
		if (gone.includes(String(params.name)))
			throw HttpResponse.json(
				{ type: "about:blank", title: "Not found", status: 404 },
				{ status: 404 },
			);
		return getGetNetworkResponseMock({
			project: String(params.project),
			name: String(params.name),
			status: "succeeded",
		});
	});
}

test("after opening networks a, b, c, d and c again in turn, Recent lists c, d, b", async () => {
	// Arrange
	server.use(networksThatExist());
	const { router } = await renderWithRouter({
		initialLocation: "/projects/gb/networks/a",
	});
	for (const name of ["b", "c", "d", "c"])
		await act(async () =>
			router.navigate({
				to: "/projects/$project/networks/$name",
				params: { project: "gb", name },
			}),
		);
	await screen.findByRole("button", { name: "Search" });

	// Act
	await openWithKeys();

	// Assert
	await waitFor(() =>
		expect(groupRows("Recent")).toEqual([
			"cResultsgb",
			"dResultsgb",
			"bResultsgb",
		]),
	);
	expect(stored()).toEqual([
		{ project: "gb", name: "c" },
		{ project: "gb", name: "d" },
		{ project: "gb", name: "b" },
	]);
});

test("after b is deleted from another client, the next open lists d, c, and storage no longer holds b", async () => {
	// Arrange
	localStorage.setItem(
		RECENT,
		JSON.stringify([
			{ project: "gb", name: "d" },
			{ project: "gb", name: "c" },
			{ project: "vn", name: "b" },
		]),
	);
	server.use(networksThatExist());
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();
	await waitFor(() => expect(groupRows("Recent")).toHaveLength(3));
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(queryPalette()).toBeNull());
	server.use(networksThatExist(["b"]));

	// Act
	await openWithKeys();

	// Assert
	await waitFor(() =>
		expect(groupRows("Recent")).toEqual(["dResultsgb", "cResultsgb"]),
	);
	await waitFor(() =>
		expect(stored()).toEqual([
			{ project: "gb", name: "d" },
			{ project: "gb", name: "c" },
		]),
	);
});

test("inside gb with 7 networks, two of them recent, In gb lists the 4 others updated last, and the groups run Recent, In gb, Projects, Navigate", async () => {
	// Arrange
	localStorage.setItem(
		RECENT,
		JSON.stringify([
			{ project: "gb", name: "n1" },
			{ project: "gb", name: "n4" },
		]),
	);
	server.use(
		networksThatExist(),
		getListNetworksMockHandler(
			page(
				[6, 1, 3, 7, 2, 5, 4].map((at) =>
					getGetNetworkResponseMock({
						project: "gb",
						name: `n${at}`,
						status: "not_run",
						updated_at: minutesAgo(at),
					}),
				),
			),
		),
	);
	await renderWithRouter({ initialLocation: "/projects/gb" });
	await screen.findByRole("button", { name: "Search" });

	// Act
	await openWithKeys();

	// Assert
	await waitFor(() =>
		expect(groupRows("Recent")).toEqual(["n1Resultsgb", "n4Resultsgb"]),
	);
	expect(groupRows("In gb")).toEqual([
		"n2No resultsgb",
		"n3No resultsgb",
		"n5No resultsgb",
		"n6No resultsgb",
	]);
	expect(groups()).toEqual(["Recent", "In gb", "Projects", "Navigate"]);
	expect(selected()).toEqual(["n1Resultsgb"]);
});

test("with 6 projects, Projects lists the 4 updated last, newest first, the same four Home shows first", async () => {
	// Arrange
	const projects = [30, 10, 60, 20, 50, 40].map((at) =>
		getGetProjectResponseMock({
			name: `p${at}`,
			network_count: 0,
			last_updated_at: minutesAgo(at),
		}),
	);
	server.use(
		getListProjectsMockHandler(({ request }) => {
			const params = new URL(request.url).searchParams;
			return page(
				params.get("sort") === "-last_updated_at"
					? [...projects].sort((a, b) =>
							b.last_updated_at.localeCompare(a.last_updated_at),
						)
					: projects,
			);
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	const home = await waitFor(() => {
		const cards = screen
			.getAllByRole("link")
			.filter((link) =>
				/^\/projects\/[^/]+$/.test(link.getAttribute("href") ?? ""),
			)
			.map((link) => within(link).getByText(/^p\d+$/).textContent);
		expect(cards).toHaveLength(6);
		return cards;
	});

	// Act
	await openWithKeys();

	// Assert
	expect(groupRows("Projects")).toEqual(["p10", "p20", "p30", "p40"]);
	expect(home.slice(0, 4)).toEqual(groupRows("Projects"));
	expect(groups()).toEqual(["Projects", "Navigate"]);
});

test("with localStorage throwing, a network's page and the palette open with no Recent group and no error, and nothing is written", async () => {
	// Arrange
	const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
		throw new DOMException("blocked", "SecurityError");
	});
	const write = vi.spyOn(Storage.prototype, "setItem");
	onTestFinished(() => {
		read.mockRestore();
		write.mockRestore();
	});
	server.use(networksThatExist());
	await renderWithRouter({ initialLocation: "/projects/gb/networks/a" });
	await screen.findByRole("button", { name: "Search" });

	// Act
	await openWithKeys();

	// Assert
	await waitFor(() => expect(groups()).toContain("Projects"));
	expect(groups()).not.toContain("Recent");
	expect(write.mock.calls.filter(([key]) => key === RECENT)).toEqual([]);
	// Before the stores reset after each test, which writes to storage.
	read.mockRestore();
	write.mockRestore();
});

function remember(...names: string[]) {
	localStorage.setItem(
		RECENT,
		JSON.stringify(names.map((name) => ({ project: "gb", name }))),
	);
}

async function openOnHomeAndClose(rowCount: number) {
	const rendered = await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();
	await waitFor(() => expect(groupRows("Recent")).toHaveLength(rowCount));
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(queryPalette()).toBeNull());
	return rendered;
}

test("a cached Recent network deleted since cannot be opened while its re-check is pending, and drops out once it answers 404", async () => {
	// Arrange
	remember("b", "c");
	server.use(networksThatExist());
	const { router } = await openOnHomeAndClose(2);
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getGetNetworkMockHandler(async ({ params }) => {
			if (params.name !== "b")
				return getGetNetworkResponseMock({
					project: "gb",
					name: String(params.name),
					status: "succeeded",
				});
			await held.opened;
			throw HttpResponse.json(
				{ type: "about:blank", title: "Not found", status: 404 },
				{ status: 404 },
			);
		}),
	);

	// Act
	await openWithKeys();
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(placeholders("Recent")).toBeGreaterThan(0));
	expect(groupRows("Recent")).toEqual([]);
	expect(selected()).toEqual([]);
	expect(router.state.location.pathname).toBe("/");

	// Act
	held.release();

	// Assert
	await waitFor(() => expect(groupRows("Recent")).toEqual(["cResultsgb"]));
	expect(selected()).toEqual(["cResultsgb"]);
});

test("a cached Recent network whose re-check fails with 500 is left out, and storage still holds it", async () => {
	// Arrange
	remember("b", "c");
	server.use(networksThatExist());
	await openOnHomeAndClose(2);
	server.use(
		getGetNetworkMockHandler(({ params }) => {
			if (params.name === "b")
				throw HttpResponse.json(
					{ type: "about:blank", title: "Boom", status: 500 },
					{ status: 500 },
				);
			return getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				status: "succeeded",
			});
		}),
	);

	// Act
	await openWithKeys();

	// Assert
	await waitFor(() => expect(groupRows("Recent")).toEqual(["cResultsgb"]));
	expect(stored()).toEqual([
		{ project: "gb", name: "b" },
		{ project: "gb", name: "c" },
	]);
});

test("reopening the palette before it has finished closing reads Recent again", async () => {
	// Arrange
	remember("b");
	server.use(networksThatExist());
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();
	await waitFor(() => expect(groupRows("Recent")).toEqual(["bResultsgb"]));
	const ctrlK = { key: "k", code: "KeyK", ctrlKey: true };

	// Act
	fireEvent.keyDown(document.activeElement ?? document.body, ctrlK);
	fireEvent.keyUp(document.activeElement ?? document.body, ctrlK);
	remember("c");
	fireEvent.keyDown(document.activeElement ?? document.body, ctrlK);

	// Assert
	await waitFor(() => expect(groupRows("Recent")).toEqual(["cResultsgb"]));
});

test("a Recent lookup that fails with 500 is not retried, so its group leaves at once even where the app retries", async () => {
	// Arrange
	remember("b");
	server.use(
		getGetNetworkMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			);
		}),
	);
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	queryClient.setDefaultOptions({
		queries: { ...queryClient.getDefaultOptions().queries, retry: 3 },
	});

	// Act
	await openWithKeys();

	// Assert
	await waitFor(() => expect(groups()).toEqual(["Projects", "Navigate"]));
	expect(selected()).toEqual(["vn"]);
});

test("storage holding a network twice lists it once", async () => {
	// Arrange
	remember("b", "b", "c", "d");
	server.use(networksThatExist());
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });

	// Act
	await openWithKeys();

	// Assert
	await waitFor(() =>
		expect(groupRows("Recent")).toEqual([
			"bResultsgb",
			"cResultsgb",
			"dResultsgb",
		]),
	);
});

test("nothing is selected while Recent is still loading, and its first row once it arrives", async () => {
	// Arrange
	remember("b");
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getGetNetworkMockHandler(async ({ params }) => {
			await held.opened;
			return getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				status: "succeeded",
			});
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });

	// Act
	await openWithKeys();

	// Assert
	await waitFor(() =>
		expect(groupRows("Projects")).toEqual(["vn", "GB zonal"]),
	);
	await waitFor(() => expect(placeholders("Recent")).toBeGreaterThan(0));
	expect(selected()).toEqual([]);
	expect(palette().getByRole("status")).toHaveTextContent("Loading…");

	// Act
	held.release();

	// Assert
	await waitFor(() => expect(selected()).toEqual(["bResultsgb"]));
	expect(palette().getByRole("status")).toHaveTextContent("");
});

test("Projects before typing draws 4 placeholders while it loads", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListProjectsMockHandler(async () => {
			await held.opened;
			return page([]);
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/gb" });
	await screen.findByRole("button", { name: "Search" });

	// Act
	await openWithKeys();

	// Assert
	await waitFor(() => expect(placeholders("Projects")).toBe(4));
});

async function typeOnFakeTimeouts(text: string) {
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	const opened = await openWithKeys();
	// Timeouts and the clock only: faking intervals here leaves later tests' dialogs
	// unable to close.
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
	fireEvent.change(opened.getByRole("combobox", { name: "Search" }), {
		target: { value: text },
	});
	await act(async () => vi.advanceTimersByTimeAsync(150));
}

function heldSearch() {
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			if (!new URL(request.url).searchParams.has("search")) return page([]);
			await held.opened;
			return page([summary("vn", "new vn")]);
		}),
	);
	return held;
}

test("a search still held 150ms after it is sent draws placeholders, and not a moment before", async () => {
	// Arrange
	heldSearch();
	await typeOnFakeTimeouts("n");

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(149));

	// Assert
	expect(palette().queryAllByRole("group", { name: "Networks" })).toEqual([]);

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(2));

	// Assert
	expect(placeholders("Networks")).toBeGreaterThan(0);
});

test("a row selected with ↓ before a held search draws its placeholders stays selected once they draw", async () => {
	// Arrange
	heldSearch();
	await typeOnFakeTimeouts("zonal");
	await act(async () => vi.advanceTimersByTimeAsync(10));
	expect(groupRows("Projects")).toEqual(["GB zonal"]);

	// Act
	fireEvent.keyDown(palette().getByRole("combobox", { name: "Search" }), {
		key: "ArrowDown",
	});
	await act(async () => vi.advanceTimersByTimeAsync(150));

	// Assert
	expect(placeholders("Networks")).toBeGreaterThan(0);
	expect(activeOption()).toBe("GB zonal");
});

test("a search answered within 150ms of being sent shows its rows and never a placeholder", async () => {
	// Arrange
	const held = heldSearch();
	await typeOnFakeTimeouts("n");
	let drawn = false;
	const watching = new MutationObserver(() => {
		drawn ||= document.querySelector("[data-slot=skeleton]") !== null;
	});
	watching.observe(document.body, { childList: true, subtree: true });
	onTestFinished(() => watching.disconnect());

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(100));
	held.release();
	await act(async () => vi.advanceTimersByTimeAsync(200));

	// Assert
	expect(groupRows("Networks")).toEqual(["new vnResults, no runvn"]);
	expect(drawn).toBe(false);
});

test("inside gb with the server held, typing wind and Enter at once opens the local network", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListNetworksMockHandler(
			page([
				getGetNetworkResponseMock({
					project: "gb",
					name: "wind",
					status: "not_run",
				}),
			]),
		),
		getListAllNetworksMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("search")) await held.opened;
			return page([]);
		}),
		getListProjectsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("search")) await held.opened;
			return page([]);
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/gb",
	});
	await screen.findByRole("button", { name: "Search" });
	const opened = await openWithKeys();
	await waitFor(() => expect(groupRows("In gb")).toHaveLength(1));

	// Act
	await userEvent.type(
		opened.getByRole("combobox", { name: "Search" }),
		"wind",
	);
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/gb/networks/wind"),
	);
});

test("inside gb with its networks still loading, an empty server answer does not say No results found.", async () => {
	// Arrange
	const local = gate();
	onTestFinished(local.release);
	server.use(
		getListNetworksMockHandler(async () => {
			await local.opened;
			return page([]);
		}),
	);
	let said = false;
	const watching = new MutationObserver(() => {
		said ||=
			document.querySelector("[data-slot=command-empty]") !== null ||
			(document
				.querySelector("[role=dialog] [role=status]")
				?.textContent?.includes("No results found.") ??
				false);
	});
	watching.observe(document.body, {
		childList: true,
		subtree: true,
		characterData: true,
	});
	onTestFinished(() => watching.disconnect());
	await openAndType("/projects/gb/networks/b", "zzz");
	await waitFor(() => expect(placeholders("In gb")).toBeGreaterThan(0));

	// Assert
	expect(said).toBe(false);

	// Act
	local.release();

	// Assert
	expect(
		await palette().findByText("No results found.", {
			selector: "[data-slot=command-empty]",
		}),
	).toBeVisible();
});

test("a search slower than typing keeps its placeholders through the next keystroke and never shows the groups from before typing", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("search")) await held.opened;
			return page([]);
		}),
		getListProjectsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("search")) await held.opened;
			return page(PROJECTS);
		}),
	);
	await typeOnFakeTimeouts("n");
	await act(async () => vi.advanceTimersByTimeAsync(151));
	expect(placeholders("Networks")).toBeGreaterThan(0);
	await act(async () => vi.advanceTimersByTimeAsync(400));

	// Act
	fireEvent.change(palette().getByRole("combobox", { name: "Search" }), {
		target: { value: "ne" },
	});
	await act(async () => vi.advanceTimersByTimeAsync(10));

	// Assert
	expect(rows()).not.toContain("Home");
	expect(rows()).not.toContain("vn");
	expect(placeholders("Networks")).toBeGreaterThan(0);
	expect(groupRows("Navigate")).toEqual([
		"Networks",
		"New project",
		"New network",
	]);
});

test("opening with a Recent lookup still out shows Projects and Navigate at once, with nothing selected below it", async () => {
	// Arrange
	remember("b");
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getGetNetworkMockHandler(async ({ params }) => {
			await held.opened;
			return getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				status: "succeeded",
			});
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });

	// Act
	await openWithKeys();

	// Assert
	expect(groups()).toEqual(expect.arrayContaining(["Projects", "Navigate"]));
	expect(groupRows("Navigate")).toHaveLength(5);
	expect(selected()).toEqual([]);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(router.state.location.pathname).toBe("/");
	expect(queryPalette()).not.toBeNull();
});

test("Backspace after an empty answer drops No results found. at once", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("search") === "z")
				await held.opened;
			return page([]);
		}),
		getListProjectsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("search") === "z")
				await held.opened;
			return page([]);
		}),
	);
	await openAndType("/", "zz");
	await palette().findByText("No results found.", {
		selector: "[data-slot=command-empty]",
	});

	// Act
	await userEvent.type(
		palette().getByRole("combobox", { name: "Search" }),
		"{Backspace}",
	);

	// Assert
	expect(palette().queryByText("No results found.")).toBeNull();
	expect(palette().getByRole("status")).not.toHaveTextContent(
		"No results found.",
	);
});

test("inside gb with solar and wind cached, typing w leaves only wind in In gb at once", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(
			page(
				["solar", "wind"].map((name) =>
					getGetNetworkResponseMock({
						project: "gb",
						name,
						status: "not_run",
					}),
				),
			),
		),
	);
	await renderWithRouter({ initialLocation: "/projects/gb" });
	await screen.findByRole("button", { name: "Search" });
	const opened = await openWithKeys();
	await waitFor(() => expect(groupRows("In gb")).toHaveLength(2));

	// Act
	await userEvent.type(opened.getByRole("combobox", { name: "Search" }), "w");

	// Assert
	expect(groupRows("In gb")).toEqual(["windNo resultsgb"]);
	expect(rows()).not.toContain("solarNo resultsgb");
});

test("a search still loading once the spinner shows says Loading… to a screen reader", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("search")) await held.opened;
			return page([]);
		}),
	);

	// Act
	await openAndType("/", "n");

	// Assert
	await waitFor(() => expect(spinner()).not.toBeNull());
	expect(palette().getByRole("status")).toHaveTextContent("Loading…");

	// Act
	held.release();

	// Assert
	await waitFor(() =>
		expect(palette().getByRole("status")).not.toHaveTextContent("Loading…"),
	);
});

test("a later 404 does not forget a network another tab opened again after an earlier 404 dropped it", async () => {
	// Arrange
	remember("b", "c");
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getGetNetworkMockHandler(async ({ params }) => {
			if (params.name === "c") await held.opened;
			throw HttpResponse.json(
				{ type: "about:blank", title: "Not found", status: 404 },
				{ status: 404 },
			);
		}),
	);
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();
	await waitFor(() => expect(stored()).toEqual([{ project: "gb", name: "c" }]));
	remember("b", "c");

	// Act
	held.release();

	// Assert
	await waitFor(() => expect(stored()).toEqual([{ project: "gb", name: "b" }]));
});

test("a 404 cached from an earlier open neither hides nor forgets a network that this open finds", async () => {
	// Arrange
	remember("b", "c");
	server.use(networksThatExist());
	await openOnHomeAndClose(2);
	server.use(networksThatExist(["b"]));
	await openWithKeys();
	await waitFor(() => expect(groupRows("Recent")).toEqual(["cResultsgb"]));
	await waitFor(() => expect(stored()).toEqual([{ project: "gb", name: "c" }]));
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(queryPalette()).toBeNull());
	remember("b", "c");
	const held = gate();
	onTestFinished(held.release);
	let asked = false;
	server.use(
		getGetNetworkMockHandler(async ({ params }) => {
			if (params.name === "b") {
				asked = true;
				await held.opened;
			}
			return getGetNetworkResponseMock({
				project: "gb",
				name: String(params.name),
				status: "succeeded",
			});
		}),
	);

	// Act
	await openWithKeys();
	await waitFor(() => expect(asked).toBe(true));
	await waitFor(() => expect(placeholders("Recent")).toBeGreaterThan(0));

	// Assert
	expect(stored()).toEqual([
		{ project: "gb", name: "b" },
		{ project: "gb", name: "c" },
	]);
	expect(groupRows("Recent")).toEqual([]);

	// Act
	held.release();

	// Assert
	await waitFor(() =>
		expect(groupRows("Recent")).toEqual(["bResultsgb", "cResultsgb"]),
	);
	expect(stored()).toEqual([
		{ project: "gb", name: "b" },
		{ project: "gb", name: "c" },
	]);
});

test("on a network's page, a palette re-check of that network answering 404 leaves the page behind as it was", async () => {
	// Arrange
	server.use(networksThatExist());
	await renderWithRouter({ initialLocation: "/projects/gb/networks/b" });
	await screen.findByRole("button", { name: "Search" });
	await waitFor(() => expect(stored()).toEqual([{ project: "gb", name: "b" }]));
	server.use(networksThatExist(["b"]));

	// Act
	await openWithKeys();
	await waitFor(() => expect(groups()).toEqual(["Projects", "Navigate"]));
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(queryPalette()).toBeNull());

	// Assert
	expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
	expect(screen.getByRole("button", { name: "Search" })).toBeVisible();
});

test("Projects before typing is not retried after a 500, so it leaves at once even where the app retries", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			);
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/gb",
	});
	await screen.findByRole("button", { name: "Search" });
	queryClient.setDefaultOptions({
		queries: { ...queryClient.getDefaultOptions().queries, retry: 3 },
	});

	// Act
	await openWithKeys();

	// Assert
	await waitFor(() => expect(groups()).toEqual(["Navigate"]));
	expect(selected()).toEqual(["Home"]);
});

test.each(["{", '[{"project":1,"name":"b"},"b",null]'])(
	"stored Recent of %s shows no Recent group",
	async (corrupt) => {
		// Arrange
		localStorage.setItem(RECENT, corrupt);
		server.use(networksThatExist());
		await renderWithRouter({ initialLocation: "/" });
		await screen.findByRole("button", { name: "Search" });

		// Act
		await openWithKeys();

		// Assert
		await waitFor(() => expect(groups()).toEqual(["Projects", "Navigate"]));
	},
);

test("inside gb, with its networks failing to load, In gb says Couldn't load this project's networks. while Other projects keeps Search failed. Keep typing to retry.", async () => {
	// Arrange
	const boom = () => {
		throw HttpResponse.json(
			{ type: "about:blank", title: "Boom", status: 500 },
			{ status: 500 },
		);
	};
	server.use(
		getListNetworksMockHandler(boom),
		getListAllNetworksMockHandler(boom),
	);

	// Act
	await openAndType("/projects/gb/networks/wind%20base/map", "wind");

	// Assert
	await waitFor(() =>
		expect(
			group("In gb").getByText("Couldn't load this project's networks."),
		).toBeVisible(),
	);
	expect(
		group("In gb").queryByText("Search failed. Keep typing to retry."),
	).toBeNull();
	await waitFor(() =>
		expect(
			group("Other projects").getByText("Search failed. Keep typing to retry."),
		).toBeVisible(),
	);
	expect(palette().getByRole("status")).toHaveTextContent(
		"Couldn't load this project's networks.",
	);
	expect(palette().getByRole("status")).toHaveTextContent(
		"Search failed. Keep typing to retry.",
	);
});

test("inside gb, a failed refetch of its empty networks list says Couldn't load this project's networks., not No results found.", async () => {
	// Arrange
	let reads = 0;
	server.use(
		getListNetworksMockHandler(() => {
			reads += 1;
			if (reads > 1)
				throw HttpResponse.json(
					{ type: "about:blank", title: "Boom", status: 500 },
					{ status: 500 },
				);
			return page([]);
		}),
	);
	const { queryClient } = await openAndType("/projects/gb", "wind");
	await palette().findByText("No results found.", {
		selector: "[data-slot=command-empty]",
	});

	// Act
	await act(async () => queryClient.refetchQueries({ type: "active" }));

	// Assert
	await waitFor(() =>
		expect(
			group("In gb").getByText("Couldn't load this project's networks."),
		).toBeVisible(),
	);
	expect(palette().queryByText("No results found.")).toBeNull();
	expect(palette().getByRole("status")).toHaveTextContent(
		"Couldn't load this project's networks.",
	);
});

test("the palette has a Close button a screen reader can reach, which closes it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();

	// Act
	await userEvent.click(palette().getByRole("button", { name: "Close" }));

	// Assert
	await waitFor(() => expect(queryPalette()).toBeNull());
});

test("the Search pill says it opens a dialog, and whether that dialog is open", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	const pill = await screen.findByRole("button", { name: "Search" });
	expect(pill).toHaveAttribute("aria-haspopup", "dialog");
	expect(pill).toHaveAttribute("aria-expanded", "false");

	// Act
	await userEvent.click(pill);

	// Assert
	expect(pill).toHaveAttribute("aria-expanded", "true");
});

test("inside gb with no networks cached and a refetch that will find wind still out, typing wind does not say No results found.", async () => {
	// Arrange
	const refetch = gate();
	onTestFinished(refetch.release);
	let reads = 0;
	server.use(
		getListNetworksMockHandler(async () => {
			reads += 1;
			if (reads === 1) return page([]);
			await refetch.opened;
			return page([
				getGetNetworkResponseMock({
					project: "gb",
					name: "wind",
					status: "not_run",
				}),
			]);
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/gb",
	});
	await screen.findByRole("button", { name: "Search" });
	const opened = await openWithKeys();
	act(() => {
		void queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey("gb"),
		});
	});
	await waitFor(() => expect(reads).toBe(2));
	let said = false;
	const watching = new MutationObserver(() => {
		said ||= document.querySelector("[data-slot=command-empty]") !== null;
	});
	watching.observe(document.body, { childList: true, subtree: true });
	onTestFinished(() => watching.disconnect());

	// Act
	await userEvent.type(
		opened.getByRole("combobox", { name: "Search" }),
		"wind",
	);

	// Assert
	await waitFor(() => expect(placeholders("In gb")).toBeGreaterThan(0));
	expect(said).toBe(false);

	// Act
	refetch.release();

	// Assert
	await waitFor(() => expect(groupRows("In gb")).toEqual(["windNo resultsgb"]));
});

test("clearing the box while placeholders are up shows the cached Projects at once", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("search")) await held.opened;
			return page([]);
		}),
		getListProjectsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("search")) await held.opened;
			return page(
				[...PROJECTS].sort((a, b) =>
					b.last_updated_at.localeCompare(a.last_updated_at),
				),
			);
		}),
	);
	await openAndType("/", "n");
	await waitFor(() => expect(placeholders("Projects")).toBeGreaterThan(0));

	// Act
	await userEvent.clear(palette().getByRole("combobox", { name: "Search" }));

	// Assert
	expect(groupRows("Projects")).toEqual(["vn", "GB zonal"]);
});

test("when a late answer returns the selection to the first row, that row is scrolled into view", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			if (!new URL(request.url).searchParams.has("search")) return page([]);
			await held.opened;
			return page([summary("vn", "vn base")]);
		}),
	);
	await openAndType("/", "n");
	await waitFor(() =>
		expect(groupRows("Projects")).toEqual(["vn", "GB zonal"]),
	);
	await userEvent.keyboard("{End}");
	const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
	onTestFinished(() => scrolled.mockRestore());

	// Act
	held.release();

	// Assert
	await waitFor(() => expect(selected()).toEqual(["vn baseResults, no runvn"]));
	await waitFor(() =>
		expect(scrolled.mock.contexts).toContain(
			palette().getByRole("option", { name: /vn base/ }),
		),
	);
});

test("on a page that does not exist, New project in the palette opens its dialog", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/does-not-exist" });
	await screen.findByRole("button", { name: "Search" });
	const opened = await openWithKeys();

	// Act
	await userEvent.click(opened.getByRole("option", { name: "New project" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "New project" }),
	).toBeVisible();
});

test("a failed search while another still loads announces both, apart", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.has("search"))
				throw HttpResponse.json(
					{ type: "about:blank", title: "Boom", status: 500 },
					{ status: 500 },
				);
			return page([]);
		}),
		getListProjectsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("search")) await held.opened;
			return page([]);
		}),
	);

	// Act
	await openAndType("/", "n");

	// Assert
	await waitFor(() =>
		expect(palette().getByRole("status")).toHaveTextContent(
			"Search failed. Keep typing to retry. Loading…",
		),
	);
});

test("offline, a further character after an empty answer does not say No results found.", async () => {
	// Arrange
	withNoProjects();
	await openAndType("/", "zzz");
	await palette().findByText("No results found.", {
		selector: "[data-slot=command-empty]",
	});
	onTestFinished(() => onlineManager.setOnline(true));
	onlineManager.setOnline(false);

	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

	// Act
	fireEvent.change(palette().getByRole("combobox", { name: "Search" }), {
		target: { value: "zzzz" },
	});
	await act(async () => vi.advanceTimersByTimeAsync(200));

	// Assert
	expect(palette().queryByText("No results found.")).toBeNull();
	expect(palette().getByRole("status")).not.toHaveTextContent(
		"No results found.",
	);
});

test("after a pick, the selection returns to the first row when the rows change", async () => {
	// Arrange
	withNoProjects();
	server.use(
		getListAllNetworksMockHandler(({ request }) =>
			page(
				new URL(request.url).searchParams.get("search") === "ne"
					? [summary("vn", "new a"), summary("vn", "new b")]
					: [summary("vn", "new a")],
			),
		),
	);
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();
	await userEvent.keyboard("ne");
	await waitFor(() => expect(groupRows("Networks")).toHaveLength(2));
	await userEvent.keyboard("{ArrowDown}");
	expect(selected()).toEqual(["new bResults, no runvn"]);

	// Act
	await userEvent.keyboard("w");
	await waitFor(() => expect(groupRows("Networks")).toHaveLength(1));
	await userEvent.keyboard("{Backspace}");

	// Assert
	await waitFor(() => expect(groupRows("Networks")).toHaveLength(2));
	expect(selected()).toEqual(["new aResults, no runvn"]);
});

test("inside gb, a gb network the server finds but the cached list lacks shows under In gb", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(
			page([
				getGetNetworkResponseMock({
					project: "gb",
					name: "wind a",
					status: "not_run",
					updated_at: minutesAgo(20),
				}),
			]),
		),
		getListAllNetworksMockHandler(({ request }) =>
			new URL(request.url).searchParams.has("search")
				? page([
						summary("gb", "wind a"),
						summary("gb", "wind new", "succeeded", null, 5),
					])
				: page([]),
		),
	);

	// Act
	await openAndType("/projects/gb", "wind");

	// Assert
	await waitFor(() =>
		expect(groupRows("In gb")).toEqual([
			"wind newResults, no rungb",
			"wind aNo resultsgb",
		]),
	);
	expect(groups()).toEqual(["In gb"]);
});

test("after clearing the box, a new search shows none of the rows from before it, and Enter opens nothing", async () => {
	// Arrange
	const held = gate();
	onTestFinished(held.release);
	server.use(
		getListAllNetworksMockHandler(async ({ request }) => {
			const search = new URL(request.url).searchParams.get("search");
			if (search === null) return page([]);
			if (search === "2030") return page([summary("gb", "gb 2030")]);
			await held.opened;
			return page([summary("gb", "gb wind")]);
		}),
	);
	const { router } = await openAndType("/", "2030");
	await waitFor(() =>
		expect(groupRows("Networks")).toEqual(["gb 2030Results, no rungb"]),
	);
	const box = palette().getByRole("combobox", { name: "Search" });

	// Act
	await userEvent.clear(box);
	await userEvent.type(box, "wind");
	await waitFor(() => expect(spinner()).not.toBeNull());
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(groupRows("Networks")).toEqual([]);
	expect(queryPalette()).not.toBeNull();
	expect(router.state.location.pathname).toBe("/");
});

test("with Recent's placeholders up, typing draws no search placeholders until 150ms after the search is sent", async () => {
	// Arrange
	remember("b");
	const recentHeld = gate();
	onTestFinished(recentHeld.release);
	server.use(
		getGetNetworkMockHandler(async () => {
			await recentHeld.opened;
			return getGetNetworkResponseMock({ project: "gb", name: "b" });
		}),
	);
	heldSearch();
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	const opened = await openWithKeys();
	await waitFor(() => expect(placeholders("Recent")).toBeGreaterThan(0));
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

	// Act
	fireEvent.change(opened.getByRole("combobox", { name: "Search" }), {
		target: { value: "n" },
	});
	await act(async () => vi.advanceTimersByTimeAsync(150));
	await act(async () => vi.advanceTimersByTimeAsync(149));

	// Assert
	expect(palette().queryAllByRole("group", { name: "Networks" })).toEqual([]);

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(2));

	// Assert
	expect(placeholders("Networks")).toBeGreaterThan(0);
});

test("a trailing space keeps the row picked with ↓", async () => {
	// Arrange
	await openAndType("/", "n");
	await waitFor(() =>
		expect(groupRows("Projects")).toEqual(["vn", "GB zonal"]),
	);
	await userEvent.keyboard("{ArrowDown}");
	expect(selected()).toEqual(["GB zonal"]);

	// Act
	await userEvent.type(
		palette().getByRole("combobox", { name: "Search" }),
		" ",
	);

	// Assert
	expect(selected()).toEqual(["GB zonal"]);
	expect(activeOption()).toBe("GB zonal");
});

test("inside gb, its networks failing to load says so at once even where the app retries", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			);
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/gb/networks/wind%20base/map",
	});
	await screen.findByRole("button", { name: "Search" });
	queryClient.removeQueries({ queryKey: getListNetworksQueryKey("gb") });
	queryClient.setDefaultOptions({
		queries: { ...queryClient.getDefaultOptions().queries, retry: 3 },
	});

	// Act
	await userEvent.type(
		(await openWithKeys()).getByRole("combobox", { name: "Search" }),
		"wind",
	);

	// Assert
	await waitFor(() =>
		expect(
			group("In gb").getByText("Couldn't load this project's networks."),
		).toBeVisible(),
	);
});

function arrangeComponents(more: Record<string, string[]> = {}) {
	const rows: Record<string, string[]> = {
		buses: ["Bus_NI", "NI North", "NI South", "Scotland"],
		generators: ["NI gas", "Wales wind"],
		...more,
	};
	arrange({
		rows: Object.fromEntries(
			Object.entries(rows).map(([type, names]) => [
				type,
				names.map((name) => ({ component_type: type, name })),
			]),
		),
	});
	const asked: string[][] = [];
	server.use(
		getGetComponentColumnsMockHandler(({ request }) => {
			const search = new URL(request.url).searchParams;
			const types = search.getAll("type");
			// The palette's read asks for names alone; the map preview's asks for more.
			if (!search.has("attribute")) asked.push(types);
			return {
				version_id: "v7",
				limit: null,
				offset: 0,
				types: Object.fromEntries(
					types.map((type) => [
						type,
						{
							name: rows[type] ?? [],
							columns: {},
							total: rows[type]?.length ?? 0,
						},
					]),
				),
			};
		}),
	);
	return asked;
}

test("in a network, a type's name then some text ranks that type's components first, then the whole text in every type, from one read of every name", async () => {
	// Arrange
	const asked = arrangeComponents({ links: ["Bus NI - Scotland"] });
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Search" });
	const dialog = await openWithKeys();

	// Act
	await userEvent.type(dialog.getByRole("combobox"), "Bus NI");

	// Assert
	const found = within(
		await dialog.findByRole("group", { name: "Components" }),
	);
	await waitFor(() =>
		expect(
			found.getAllByRole("option").map((option) => option.textContent),
		).toEqual([
			"NI NorthBuses",
			"NI SouthBuses",
			"Bus_NIBuses",
			"Bus NI - ScotlandLinks",
		]),
	);
	expect(asked).toEqual([
		["buses", "links", "transformers", "generators", "loads", "carriers"],
	]);
});

test("in a network, text alone finds names holding it in every type, those starting with it first, and a type's name offers its table", async () => {
	// Arrange
	arrangeComponents();
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Search" });
	const dialog = await openWithKeys();

	// Act
	await userEvent.type(dialog.getByRole("combobox"), "ni");

	// Assert
	const found = within(
		await dialog.findByRole("group", { name: "Components" }),
	);
	await waitFor(() =>
		expect(
			found.getAllByRole("option").map((option) => option.textContent),
		).toEqual([
			"NI NorthBuses",
			"NI SouthBuses",
			"NI gasGenerators",
			"Bus_NIBuses",
		]),
	);

	// Act
	await userEvent.clear(dialog.getByRole("combobox"));
	await userEvent.type(dialog.getByRole("combobox"), "gen");

	// Assert
	const types = within(
		await dialog.findByRole("group", { name: "Component types" }),
	);
	expect(types.getByRole("option").textContent).toBe("Generators20");
});

test("picking a component opens its type's table with its name cell focused and marked revealed until focus leaves the grid", async () => {
	// Arrange
	arrangeComponents();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	// Opened from the pill, which a palette closing hands focus back to.
	await userEvent.click(await screen.findByRole("button", { name: "Search" }));
	const dialog = palette();
	await userEvent.type(dialog.getByRole("combobox"), "Bus NI S");
	const found = within(
		await dialog.findByRole("group", { name: "Components" }),
	);

	// Act
	await userEvent.click(await found.findByRole("option", { name: /NI South/ }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/components/buses`),
	);
	await waitFor(() => expect(queryPalette()).toBeNull());
	const cell = await screen.findByTestId(gridTestId.cell("NI South", "name"));
	await waitFor(() => expect(cell).toHaveFocus());
	// The ring shows only for :focus-visible, which a click in the palette does not give.
	expect(cell.closest("[data-grid]")).toHaveAttribute("data-revealed");

	// Act
	act(() => screen.getByRole("button", { name: "Search" }).focus());

	// Assert
	expect(cell.closest("[data-grid]")).not.toHaveAttribute("data-revealed");
});

test.each([
	["keeps a column filter that shows it", ["Scotland"], ["Scotland"]],
	["clears a column filter that hides it", ["NI South"], undefined],
])("picking a component of the type already open %s", async (_, not, left) => {
	// Arrange
	arrangeComponents();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/buses?filter=${encodeURIComponent(JSON.stringify({ name: { not } }))}`,
	});
	await screen.findByRole("button", { name: "Remove the name filter" });
	const dialog = await openWithKeys();
	await userEvent.type(dialog.getByRole("combobox"), "Bus NI S");
	const found = within(
		await dialog.findByRole("group", { name: "Components" }),
	);

	// Act
	await userEvent.click(await found.findByRole("option", { name: /NI South/ }));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("NI South", "name")),
		).toHaveFocus(),
	);
	await waitFor(() => expect(router.state.status).toBe("idle"));
	expect(router.state.location.search).toEqual(
		left === undefined ? {} : { filter: { name: { not: left } } },
	);
});

test("in a network, the search finds the names the draft gives, not the saved ones, and opens the row the table shows", async () => {
	// Arrange
	arrangeComponents();
	storeInIndexedDb("conductor", DRAFT_STORE, "gb/zonal", {
		...emptyDraft("v7"),
		series: {},
		entries: [
			{ op: "create", type: "buses", name: "NI East", body: {} },
			{
				op: "delete",
				type: "buses",
				name: "NI North",
				cascade: false,
				referrers: [],
			},
			{
				op: "update",
				type: "buses",
				name: "NI South",
				patch: { name: "NI Down" },
				before: { name: "NI South" },
			},
		],
	});
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Search" });
	const dialog = await openWithKeys();

	// Act
	await userEvent.type(dialog.getByRole("combobox"), "Bus NI");

	// Assert
	const found = within(
		await dialog.findByRole("group", { name: "Components" }),
	);
	await waitFor(() =>
		expect(
			found.getAllByRole("option").map((option) => option.textContent),
		).toEqual(["NI DownBuses", "NI EastBuses", "Bus_NIBuses"]),
	);

	// Act
	await userEvent.click(found.getByRole("option", { name: /NI Down/ }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/components/buses`),
	);
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("NI South", "name")),
		).toHaveFocus(),
	);
});

test("in a network, a stale draft's create sharing a saved name is one result", async () => {
	// Arrange
	arrangeComponents();
	storeInIndexedDb("conductor", DRAFT_STORE, "gb/zonal", {
		...emptyDraft("v7"),
		series: {},
		entries: [
			{ op: "create", type: "buses", name: "NI North", id: "n", body: {} },
		],
	});
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Search" });
	const dialog = await openWithKeys();

	// Act
	await userEvent.type(dialog.getByRole("combobox"), "NI North");

	// Assert
	const found = within(
		await dialog.findByRole("group", { name: "Components" }),
	);
	await waitFor(() =>
		expect(
			found.getAllByRole("option").map((option) => option.textContent),
		).toEqual(["NI NorthBuses"]),
	);
});

test("in a network with no lines, a line the draft creates is found", async () => {
	// Arrange
	arrangeComponents();
	storeInIndexedDb("conductor", DRAFT_STORE, "gb/zonal", {
		...emptyDraft("v7"),
		series: {},
		entries: [{ op: "create", type: "lines", name: "NI East", body: {} }],
	});
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Search" });
	const dialog = await openWithKeys();

	// Act
	await userEvent.type(dialog.getByRole("combobox"), "east");

	// Assert
	const found = within(
		await dialog.findByRole("group", { name: "Components" }),
	);
	await waitFor(() =>
		expect(
			found.getAllByRole("option").map((option) => option.textContent),
		).toEqual(["NI EastLines"]),
	);
});

test("in a network, the component types failing to load says Couldn't load this network's components. before and while typing", async () => {
	// Arrange
	arrangeComponents();
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 503 },
				{ status: 503 },
			);
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Search" });

	// Act
	const dialog = await openWithKeys();

	// Assert
	await waitFor(() =>
		expect(
			group("Components").getByText("Couldn't load this network's components."),
		).toBeVisible(),
	);

	// Act
	await userEvent.type(dialog.getByRole("combobox"), "ni");

	// Assert
	await waitFor(() =>
		expect(
			group("Components").getByText("Couldn't load this network's components."),
		).toBeVisible(),
	);
});

test("in a network, the names read failing says Couldn't load this network's components., not Keep typing to retry.", async () => {
	// Arrange
	arrangeComponents();
	server.use(
		getGetComponentColumnsMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.has("attribute"))
				return { version_id: "v7", limit: null, offset: 0, types: {} };
			throw HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 503 },
				{ status: 503 },
			);
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Search" });
	const dialog = await openWithKeys();

	// Act
	await userEvent.type(dialog.getByRole("combobox"), "ni");

	// Assert
	await waitFor(() =>
		expect(
			group("Components").getByText("Couldn't load this network's components."),
		).toBeVisible(),
	);
});

test("in a network, before typing, Components lists the types it holds above Recent", async () => {
	// Arrange
	arrangeComponents();
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Search" });

	// Act
	const dialog = await openWithKeys();

	// Assert
	const types = within(
		await dialog.findByRole("group", { name: "Components" }),
	);
	await waitFor(() =>
		expect(
			types.getAllByRole("option").map((option) => option.textContent),
		).toEqual([
			"Buses20",
			"Links31",
			"Transformers2",
			"Generators20",
			"Loads20",
			"Carriers6",
		]),
	);
	expect(groups()[0]).toBe("Components");
});

const sent = (track: ReturnType<typeof startUserpilot>, event: string) =>
	track.mock.calls.filter(([name]) => name === event);

test("Ctrl+K and the Search pill each send search_opened with how it opened", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: "/" });
	const pill = await screen.findByRole("button", { name: "Search" });

	// Act
	await openWithKeys();
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(queryPalette()).toBeNull());
	await userEvent.click(pill);

	// Assert
	expect(sent(track, "search_opened")).toEqual([
		["search_opened", { via: "shortcut" }],
		["search_opened", { via: "search_pill" }],
	]);
});

test("Enter on a Navigate entry sends search_result_picked for an action", async () => {
	// Arrange
	withNoProjects();
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();
	await userEvent.keyboard("{ArrowDown}");

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(sent(track, "search_result_picked")).toEqual([
		["search_result_picked", { kind: "action" }],
	]);
});

test("picking a project, then a network, sends search_result_picked for each", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getListAllNetworksMockHandler(({ request }) =>
			page(
				new URL(request.url).searchParams.get("search") === "2030"
					? [summary("GB zonal", "GB zonal 2030 central")]
					: [],
			),
		),
	);
	await openAndType("/", "ZONAL");

	// Act
	await userEvent.click(
		await palette().findByRole("option", { name: "GB zonal" }),
	);
	await waitFor(() => expect(queryPalette()).toBeNull());
	await userEvent.click(screen.getByRole("button", { name: "Search" }));
	await userEvent.type(
		palette().getByRole("combobox", { name: "Search" }),
		"2030",
	);
	await userEvent.click(
		await palette().findByRole("option", { name: /GB zonal 2030 central/ }),
	);

	// Assert
	expect(sent(track, "search_result_picked")).toEqual([
		["search_result_picked", { kind: "project" }],
		["search_result_picked", { kind: "network" }],
	]);
});

test("in a network, picking a component type sends component_type_opened from search, and a component its own kind", async () => {
	// Arrange
	arrangeComponents();
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await screen.findByRole("button", { name: "Search" }));
	await userEvent.type(palette().getByRole("combobox"), "gen");
	const types = within(
		await palette().findByRole("group", { name: "Component types" }),
	);

	// Act
	await userEvent.click(types.getByRole("option", { name: /Generators/ }));
	await waitFor(() => expect(queryPalette()).toBeNull());
	await userEvent.click(screen.getByRole("button", { name: "Search" }));
	await userEvent.type(palette().getByRole("combobox"), "Bus NI S");
	const found = within(
		await palette().findByRole("group", { name: "Components" }),
	);
	await userEvent.click(await found.findByRole("option", { name: /NI South/ }));

	// Assert
	expect(sent(track, "search_result_picked")).toEqual([
		["search_result_picked", { kind: "component_type" }],
		["search_result_picked", { kind: "component" }],
	]);
	expect(sent(track, "component_type_opened")).toEqual([
		[
			"component_type_opened",
			{ component_type: "generators", advanced: "no", via: "search" },
		],
	]);
});

test("typing sends search_typed once, with the count of results, after the results hold still", async () => {
	// Arrange
	const track = startUserpilot();

	// Act
	await openAndType("/", "zonal");
	await waitFor(() => expect(groupRows("Projects")).toEqual(["GB zonal"]));

	// Assert
	await waitFor(() =>
		expect(sent(track, "search_typed")).toEqual([
			["search_typed", { result_count: 1 }],
		]),
	);
});
