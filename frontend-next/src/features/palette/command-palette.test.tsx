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
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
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
	server.use(
		getGetProjectMockHandler(
			({ params }) =>
				PROJECTS.find((p) => p.name === params.project) ??
				getGetProjectResponseMock({ name: String(params.project) }),
		),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(({ request }) =>
			page(
				new URL(request.url).searchParams.get("sort") === "-last_updated_at"
					? [...PROJECTS].sort((a, b) =>
							b.last_updated_at.localeCompare(a.last_updated_at),
						)
					: PROJECTS,
			),
		),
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

function onPlatform(platform: string) {
	const spy = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
	onTestFinished(() => spy.mockRestore());
}

test("Ctrl+K opens the palette with its box focused, offering Navigate's five entries", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });

	// Act
	const opened = await openWithKeys();

	// Assert
	expect(opened.getByRole("combobox", { name: "Search" })).toHaveFocus();
	expect(opened.getByRole("group", { name: "Navigate" })).toBeVisible();
	expect(rows()).toEqual([
		"Home",
		"Projects",
		"Networks",
		"New project",
		"New network",
	]);
	expect(selected()).toEqual(["Home"]);
});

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
		opened.getByText("No results found.", {
			selector: "[data-slot=command-empty]",
		}),
	).toBeVisible();
	expect(opened.getByRole("status")).toHaveTextContent("No results found.");
	expect(opened.queryByRole("option")).toBeNull();

	// Act
	await userEvent.clear(box);
	await userEvent.type(box, "NeT");

	// Assert
	expect(rows()).toEqual(["Networks", "New network"]);
	expect(selected()).toEqual(["Networks"]);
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
		await screen.findByRole("dialog", { name: "New blank network" }),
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
		await screen.findByRole("dialog", { name: "New blank network" }),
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
	["MacIntel", "⌘ K", "Meta+K", "{Meta>}k{/Meta}"],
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
		expect(pill).toHaveTextContent(hint);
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
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });

	const hold = { key: "k", code: "KeyK", ctrlKey: true };
	fireEvent.keyDown(document.body, hold);
	const box = await screen.findByRole("combobox", { name: "Search" });

	// Act
	fireEvent.keyDown(box, { ...hold, repeat: true });
	await act(() => new Promise((settle) => setTimeout(settle, 100)));

	// Assert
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

test("the palette has a Close button a screen reader can reach, which closes it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "Search" });
	await openWithKeys();

	// Act
	await userEvent.click(
		palette().getByRole("button", { name: "Close", hidden: true }),
	);

	// Assert
	await waitFor(() => expect(queryPalette()).toBeNull());
});
