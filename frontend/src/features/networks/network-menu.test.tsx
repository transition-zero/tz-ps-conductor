import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import type { NetworkUpdate } from "@tz-ps-conductor/sdk/generated/model/networkUpdate";
import {
	getDeleteNetworkMockHandler,
	getGetNetworkResponseMock,
	getListAllNetworksMockHandler,
	getUpdateNetworkMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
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
import { holdElsewhere } from "@/test/web-locks";

function page<T>(items: T[]) {
	return { items, total: items.length, limit: items.length, offset: 0 };
}

function network(name: string): NetworkSummary {
	return {
		project: "gb",
		name,
		framework: "PyPSA",
		created_at: "2026-11-01T00:00:00Z",
		updated_at: "2026-11-01T00:00:00Z",
		version_id: "v1",
		status: "not_run",
		unfinished_run_status: null,
		component_counts: {},
		snapshot_count: 24,
	};
}

let networks: NetworkSummary[];

beforeEach(() => {
	networks = [network("base")];
	server.use(
		getListRunsMockHandler(page([])),
		getListProjectsMockHandler(
			page([getGetProjectResponseMock({ name: "gb", network_count: 1 })]),
		),
		getListAllNetworksMockHandler(() => page(networks)),
	);
});

async function openItem(item: string) {
	await renderWithRouter({ initialLocation: "/" });
	const section = within(
		await screen.findByRole("region", { name: "Networks" }),
	);
	await userEvent.click(
		await section.findByRole("button", { name: "Actions for base" }),
	);
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
	return section;
}

test("renaming a network updates its row and says so", async () => {
	// Arrange
	let sent: { project: string; name: string; data: NetworkUpdate } | undefined;
	server.use(
		getUpdateNetworkMockHandler(async ({ request, params }) => {
			sent = {
				project: params.project,
				name: params.name,
				data: await request.json(),
			};
			networks = [network("base 2030")];
			return getGetNetworkResponseMock({ name: "base 2030" });
		}),
	);
	const section = await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	const name = dialog.getByLabelText("Name");
	expect(name).toHaveValue("base");
	expect(dialog.getByRole("button", { name: "Rename" })).toBeDisabled();

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "base 2030{Enter}");

	// Assert
	expect(await section.findByRole("link", { name: "base 2030" })).toBeVisible();
	expect(sent).toEqual({
		project: "gb",
		name: "base",
		data: { name: "base 2030" },
	});
	expect(screen.getByText("Renamed to base 2030")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Rename network" })).toBeNull();
});

test("renaming a network from its menu takes its draft to the new name", async () => {
	// Arrange
	const drafted = {
		baseVersion: "v1",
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
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base"), drafted);
	server.use(
		getUpdateNetworkMockHandler(() => {
			networks = [network("base 2030")];
			return getGetNetworkResponseMock({
				project: "gb",
				name: "base 2030",
				version_id: "v2",
			});
		}),
	);
	const section = await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);

	// Act
	await userEvent.clear(dialog.getByLabelText("Name"));
	await userEvent.type(dialog.getByLabelText("Name"), "base 2030{Enter}");

	// Assert
	expect(await section.findByRole("link", { name: "base 2030" })).toBeVisible();
	await act(() => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base 2030")),
	).toMatchObject(drafted);
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base")),
	).toBeUndefined();
});

test("a second rename from the list, sent just before the first's hold of the new name runs out and answered late, still moves the draft", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	onTestFinished(() => {
		vi.runOnlyPendingTimers();
		vi.useRealTimers();
	});
	const user = userEvent.setup({
		advanceTimers: (ms) => {
			vi.advanceTimersByTime(ms);
		},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base"), {
		baseVersion: "v1",
		entries: [],
		series: {},
	});
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let second = false;
	server.use(
		getUpdateNetworkMockHandler(async ({ params, request }) => {
			const { name: to } = (await request.json()) as NetworkUpdate;
			if (params.name === "b") {
				second = true;
				await answered;
			}
			networks = [network(String(to))];
			return getGetNetworkResponseMock({
				project: "gb",
				name: String(to),
				version_id: "v2",
			});
		}),
	);
	const section = await openItem("Rename…");
	let dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	await user.clear(dialog.getByLabelText("Name"));
	await user.type(dialog.getByLabelText("Name"), "b{Enter}");
	await section.findByRole("link", { name: "b" });
	await act(async () => vi.advanceTimersByTime(9_000));
	await user.click(
		await section.findByRole("button", { name: "Actions for b" }),
	);
	await user.click(await screen.findByRole("menuitem", { name: "Rename…" }));
	dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	await user.clear(dialog.getByLabelText("Name"));
	await user.type(dialog.getByLabelText("Name"), "c{Enter}");
	await waitFor(() => expect(second).toBe(true));

	// Act
	await act(async () => vi.advanceTimersByTime(5_000));
	await act(async () => answer());

	// Assert
	expect(await section.findByRole("link", { name: "c" })).toBeVisible();
	await act(() => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "c")),
	).toBeDefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "b")),
	).toBeUndefined();
});

test("a rename holds its dialog open until the server accepts it, then renames the row", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let requests = 0;
	server.use(
		getUpdateNetworkMockHandler(async () => {
			requests += 1;
			await answered;
			networks = [network("base 2030")];
			return getGetNetworkResponseMock({ name: "base 2030" });
		}),
	);
	const section = await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "base 2030{Enter}");
	await userEvent.type(name, "{Enter}");

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: "Rename" })).toBeDisabled(),
	);
	expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
	expect(
		section.getByRole("link", { name: "base", hidden: true }),
	).toBeInTheDocument();
	answer();
	expect(await screen.findByText("Renamed to base 2030")).toBeVisible();
	expect(await section.findByRole("link", { name: "base 2030" })).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Rename network" })).toBeNull();
	expect(requests).toBe(1);
});

test("closing the tab while a rename from the menu is sent asks first", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let sent = false;
	server.use(
		getUpdateNetworkMockHandler(async () => {
			sent = true;
			await answered;
			networks = [network("base 2030")];
			return getGetNetworkResponseMock({ name: "base 2030" });
		}),
	);
	const section = await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	await userEvent.clear(dialog.getByLabelText("Name"));
	await userEvent.type(dialog.getByLabelText("Name"), "base 2030{Enter}");
	await waitFor(() => expect(sent).toBe(true));
	const leaving = new Event("beforeunload", { cancelable: true });

	// Act
	window.dispatchEvent(leaving);

	// Assert
	expect(leaving.defaultPrevented).toBe(true);
	answer();
	expect(await section.findByRole("link", { name: "base 2030" })).toBeVisible();
});

test("a refused rename keeps its dialog, with the server's refusal on the field and the name typed", async () => {
	// Arrange
	server.use(
		http.patch("*/projects/gb/networks/base", () =>
			HttpResponse.json(
				{ status: 409, detail: "gb already has a network named solved." },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	const section = await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "solved{Enter}");

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"gb already has a network named solved.",
	);
	expect(name).toBeInvalid();
	expect(name).toHaveAccessibleDescription(
		"gb already has a network named solved.",
	);
	expect(name).toHaveValue("solved");
	expect(
		section.getByRole("link", { name: "base", hidden: true }),
	).toBeInTheDocument();
});

test("deleting a network asks once, removes its row and says so", async () => {
	// Arrange
	let deleted: unknown;
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			deleted = { project: params.project, name: params.name };
			networks = [];
		}),
	);
	await openItem("Delete…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete base?" }),
	);
	expect(
		dialog.getByText(
			"This cannot be undone. The network and all its versions are removed.",
		),
	).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Networks" })).toBeNull(),
	);
	expect(deleted).toEqual({ project: "gb", name: "base" });
	expect(screen.getByText("Deleted base")).toBeVisible();
});

test("a rename from the list while another tab has the network open is not sent, and moves no draft", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base"), {
		baseVersion: "v1",
		entries: [],
		series: {},
	});
	let sent = 0;
	server.use(
		getUpdateNetworkMockHandler(() => {
			sent += 1;
			return getGetNetworkResponseMock({ name: "base 2030" });
		}),
	);
	holdElsewhere("conductor.draft/gb/base");
	await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	const name = dialog.getByLabelText("Name");

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "base 2030{Enter}");

	// Assert
	expect(await dialog.findByText("Another tab has base open.")).toBeVisible();
	expect(sent).toBe(0);
	await act(() => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base")),
	).toBeDefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base 2030")),
	).toBeUndefined();
});

test("a delete from the list while another tab has the network open is not sent, and says so", async () => {
	// Arrange
	let deleted = 0;
	server.use(
		getDeleteNetworkMockHandler(() => {
			deleted += 1;
		}),
	);
	holdElsewhere("conductor.draft/gb/base");
	await openItem("Delete…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete base?" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(await dialog.findByText("Another tab has base open.")).toBeVisible();
	expect(deleted).toBe(0);
});

test("a rename from the list holds the network's lock while it is sent", async () => {
	// Arrange
	let heldWhenSent: boolean | undefined;
	server.use(
		getUpdateNetworkMockHandler(async () => {
			heldWhenSent = ((await navigator.locks.query()).held ?? []).some(
				(each) => each.name === "conductor.draft/gb/base",
			);
			networks = [network("base 2030")];
			return getGetNetworkResponseMock({ name: "base 2030" });
		}),
	);
	const section = await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	const name = dialog.getByLabelText("Name");

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "base 2030{Enter}");

	// Assert
	expect(await section.findByRole("link", { name: "base 2030" })).toBeVisible();
	expect(heldWhenSent).toBe(true);
});

test("a refused delete shows the server's detail and keeps the dialog", async () => {
	// Arrange
	server.use(
		http.delete("*/projects/gb/networks/base", () =>
			HttpResponse.json(
				{ status: 409, detail: "A run is solving base." },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	await openItem("Delete…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete base?" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A run is solving base.",
	);
});

test("a delete refused because the network is gone reads Home again", async () => {
	// Arrange
	server.use(
		http.delete("*/projects/gb/networks/base", () => {
			networks = [];
			return HttpResponse.json(
				{ status: 404, detail: "gb has no network named base." },
				{
					status: 404,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);
	await openItem("Delete…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete base?" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"gb has no network named base.",
	);
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Networks" })).toBeNull(),
	);
});

test("a delete in flight holds its dialog open and is sent once", async () => {
	// Arrange
	let deletes = 0;
	server.use(
		getDeleteNetworkMockHandler(async () => {
			deletes += 1;
			await new Promise(() => {});
		}),
	);
	await openItem("Delete…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete base?" }),
	);
	const confirm = dialog.getByRole("button", { name: "Delete" });
	confirm.focus();

	// Act
	await userEvent.keyboard("{Enter}{Enter}{Escape}");

	// Assert
	await waitFor(() => expect(deletes).toBe(1));
	expect(screen.getByRole("dialog", { name: "Delete base?" })).toBeVisible();
	expect(dialog.queryByRole("button", { name: "Close" })).toBeNull();
});

test("Enter on a row's menu button opens the menu, not the network", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: "/" });
	(await screen.findByRole("button", { name: "Actions for base" })).focus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	).toBeVisible();
	expect(router.history.location.pathname).toBe("/");
});
