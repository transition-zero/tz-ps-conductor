import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getExportNetworkMockHandler,
	getGetExportMockHandler,
} from "@tz-ps-conductor/sdk/generated/exports/exports.msw";
import type { NetworkExport } from "@tz-ps-conductor/sdk/generated/model/networkExport";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import type { NetworkUpdate } from "@tz-ps-conductor/sdk/generated/model/networkUpdate";
import {
	getDeleteNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getUpdateNetworkMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import {
	heldIndexedDbRequests,
	holdIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { capabilities, server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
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
	expect(await screen.findByText("Renamed to base 2030")).toBeVisible();
	// The row reads the new name before the dialog closes.
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Rename network" })).toBeNull(),
	);
});

test("renaming a network from its menu names it in the row at once", async () => {
	// Arrange
	server.use(
		getUpdateNetworkMockHandler(async () => {
			networks = [network("base 2030")];
			return getGetNetworkResponseMock({ name: "base 2030" });
		}),
	);
	const section = await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	// The listing stops answering, so only what the rename writes into the cache can
	// name the network.
	server.use(http.get("*/networks", () => delay("infinite")));

	// Act
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "base 2030{Enter}");

	// Assert
	expect(await section.findByRole("link", { name: "base 2030" })).toBeVisible();
	// The grid keeps the renamed row's own link for a tick after the rows change.
	await waitFor(() =>
		expect(section.queryByRole("link", { name: "base" })).toBeNull(),
	);
});

test("the row keeps the old name until the draft has moved", async () => {
	// Arrange
	const sent: string[] = [];
	// Held from inside the handler: a hold taken earlier stops the rename's own
	// reservation, which writes before the rename is sent.
	let release = () => {};
	server.use(
		getUpdateNetworkMockHandler(async () => {
			release = holdIndexedDbWrites();
			onTestFinished(release);
			sent.push("base 2030");
			networks = [network("base 2030")];
			return getGetNetworkResponseMock({ name: "base 2030" });
		}),
	);
	const section = await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	server.use(http.get("*/networks", () => delay("infinite")));

	// Act
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "base 2030{Enter}");

	// Assert
	await waitFor(() => expect(sent).toEqual(["base 2030"]));
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	// The open dialog hides the table from the accessibility tree.
	const rows = () =>
		section
			.queryAllByRole("link", { hidden: true })
			.map((link) => link.textContent);
	expect(rows()).toContain("base");
	expect(rows()).not.toContain("base 2030");
	release();
	expect(await section.findByRole("link", { name: "base 2030" })).toBeVisible();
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
	await act(async () => draftsSettled());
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
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "c")),
	).toBeDefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "b")),
	).toBeUndefined();
});

test("renaming a network from its menu moves a draft made on the version it renamed onto the rename's version", async () => {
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
		getGetNetworkVersionMockHandler(({ params }) => ({
			version_id: String(params.versionId),
			version_number: 2,
			title: "Rename network",
			created_at: "2026-11-01T00:00:00Z",
			parent_version_id: params.versionId === "v2" ? "v1" : null,
		})),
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
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base 2030")),
	).toMatchObject({ ...drafted, baseVersion: "v2" });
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
	// The row reads the new name before the dialog closes.
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Rename network" })).toBeNull(),
	);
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

test("deleting a network forgets its cached reads, draft, so a new one of that name starts clean", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base"), {
		baseVersion: "v1",
		entries: [],
		series: {},
	});
	server.use(
		getDeleteNetworkMockHandler(() => {
			networks = [];
		}),
	);
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
	queryClient.setQueryData(["/projects/gb/networks/base"], network("base"));
	queryClient.setQueryData(["/projects/gb/networks/base/versions"], page([]));
	const section = within(
		await screen.findByRole("region", { name: "Networks" }),
	);
	await userEvent.click(
		await section.findByRole("button", { name: "Actions for base" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete base?" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await screen.findByText("Deleted base");
	expect(
		queryClient.getQueryCache().findAll({
			predicate: ({ queryKey: [key] }) =>
				String(key).startsWith("/projects/gb/networks/base"),
		}),
	).toEqual([]);
	await draftsSettled();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base")),
	).toBeUndefined();
});

test("a delete from the list keeps the network's lock until its draft is deleted", async () => {
	// Arrange
	let release = () => {};
	server.use(
		getDeleteNetworkMockHandler(() => {
			release = holdIndexedDbWrites();
			onTestFinished(release);
		}),
	);
	const locked = async () =>
		((await navigator.locks.query()).held ?? []).some(
			({ name }) => name === "conductor.draft/gb/base",
		);
	await openItem("Delete…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete base?" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

	// Assert
	expect(await locked()).toBe(true);
	release();
	await waitFor(async () => expect(await locked()).toBe(false));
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
	await act(async () => draftsSettled());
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

test("a delete from the list while a hidden tab has the network open is not sent, and says so", async () => {
	// Arrange
	let deleted = 0;
	server.use(
		getDeleteNetworkMockHandler(() => {
			deleted += 1;
		}),
	);
	holdElsewhere("conductor.present/gb/base/hidden");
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

test("a delete that finds the network already gone counts as deleted, forgets its draft and sends no networks_deleted", async () => {
	// Arrange
	const track = startUserpilot();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base"), {
		baseVersion: "v1",
		entries: [],
		series: {},
	});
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
	expect(await screen.findByText("Deleted base")).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Networks" })).toBeNull(),
	);
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base")),
	).toBeUndefined();
	expect(track).not.toHaveBeenCalled();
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

test("deleting a network sends networks_deleted with a count of one", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getDeleteNetworkMockHandler(() => {
			networks = [];
		}),
	);
	await openItem("Delete…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete base?" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await screen.findByText("Deleted base");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("networks_deleted", { count: 1 });
});

test("a refused delete sends no networks_deleted", async () => {
	// Arrange
	const track = startUserpilot();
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
	await dialog.findByRole("alert");
	expect(track).not.toHaveBeenCalled();
});

function exportsPypsa(frameworks = ["PyPSA"]) {
	server.use(
		getGetCapabilitiesMockHandler({
			...capabilities(),
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: frameworks.map((framework) => ({
					format: `${framework.toLowerCase()}-netcdf`,
					framework,
					title: `${framework} NetCDF`,
					file_extension: ".nc",
					can_import: true,
					can_export: true,
				})),
			},
		}),
	);
}

async function openRowMenu() {
	await renderWithRouter({ initialLocation: "/" });
	const section = within(
		await screen.findByRole("region", { name: "Networks" }),
	);
	await userEvent.click(
		await section.findByRole("button", { name: "Actions for base" }),
	);
	return within(await screen.findByRole("menu"));
}

test("the row menu offers the export between Make a copy and Delete, without the file's extension", async () => {
	// Arrange
	exportsPypsa();

	// Act
	const menu = await openRowMenu();

	// Assert
	await menu.findByRole("menuitem", { name: /^Export as PyPSA NetCDF/ });
	expect(
		[...document.querySelectorAll('[role="menuitem"], [role="separator"]')].map(
			(node) =>
				node.getAttribute("role") === "separator" ? "—" : node.textContent,
		),
	).toEqual([
		"Quick look",
		"Rename…",
		"Make a copy…",
		"Export as PyPSA NetCDF",
		"—",
		"Delete…",
	]);
});

test("the row menu offers no export when the network's framework has no format to export to", async () => {
	// Arrange
	exportsPypsa(["Calliope"]);

	// Act
	const menu = await openRowMenu();

	// Assert
	await menu.findByRole("menuitem", { name: "Make a copy…" });
	await waitFor(() =>
		expect(menu.queryByRole("menuitem", { name: /Export/ })).toBeNull(),
	);
});

test("the row menu's export starts the current version's export and lists it in the Activity tray", async () => {
	// Arrange
	exportsPypsa();
	const sent: { project: string; name: string; query: URLSearchParams }[] = [];
	const accepted = {
		id: "exp-1",
		status: "queued",
		project: "gb",
		name: "base",
		version_id: "v1",
		framework: "PyPSA",
		format: "pypsa-netcdf",
		file_name: "base.nc",
		has_file: false,
		submitted_at: new Date().toISOString(),
		started_at: null,
		finished_at: null,
		error: null,
		failure_reason: null,
		problems: [],
	} satisfies NetworkExport;
	server.use(
		getExportNetworkMockHandler(({ request, params }) => {
			sent.push({
				project: params.project,
				name: params.name,
				query: new URL(request.url).searchParams,
			});
			return accepted;
		}),
		getGetExportMockHandler(accepted),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base"), {
		baseVersion: "v0",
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
	});
	const menu = await openRowMenu();
	const item = await menu.findByRole("menuitem", {
		name: /^Export as PyPSA NetCDF/,
	});
	await waitFor(() =>
		expect(within(item).getByText("Saved version")).toBeVisible(),
	);

	// Act
	await userEvent.click(item);

	// Assert
	await userEvent.click(
		await screen.findByRole("button", { name: "Activity: 1 running" }),
	);
	const tray = within(await screen.findByRole("dialog", { name: "Activity" }));
	expect(tray.getByText("base")).toBeVisible();
	expect(tray.getByText("Exporting PyPSA NetCDF")).toBeVisible();
	expect(
		sent.map(({ project, name, query }) => ({
			project,
			name,
			query: Object.fromEntries(query),
		})),
	).toEqual([
		{ project: "gb", name: "base", query: { format: "pypsa-netcdf" } },
	]);
});

test("the row menu's export says Saved version when that network has a draft with changes", async () => {
	// Arrange
	exportsPypsa();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "base"), {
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
	});
	await renderWithRouter({ initialLocation: "/" });
	const section = within(
		await screen.findByRole("region", { name: "Networks" }),
	);

	// Act
	await userEvent.click(
		await section.findByRole("button", { name: "Actions for base" }),
	);

	// Assert
	const item = await screen.findByRole("menuitem", {
		name: /^Export as PyPSA NetCDF/,
	});
	await waitFor(() =>
		expect(within(item).getByText("Saved version")).toBeVisible(),
	);
	expect(within(item).queryByText(".nc")).toBeNull();
});

test("renaming a network from its menu sends network_renamed", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getUpdateNetworkMockHandler(() => {
			networks = [network("base 2030")];
			return getGetNetworkResponseMock({ name: "base 2030" });
		}),
	);
	await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	await userEvent.clear(dialog.getByLabelText("Name"));

	// Act
	await userEvent.type(dialog.getByLabelText("Name"), "base 2030{Enter}");

	// Assert
	expect(await screen.findByText("Renamed to base 2030")).toBeVisible();
	expect(track.mock.calls).toEqual([["network_renamed"]]);
});

test("a refused rename sends no network_renamed", async () => {
	// Arrange
	const track = startUserpilot();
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
	await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	await userEvent.clear(dialog.getByLabelText("Name"));

	// Act
	await userEvent.type(dialog.getByLabelText("Name"), "solved{Enter}");

	// Assert
	await dialog.findByRole("alert");
	expect(track).not.toHaveBeenCalled();
});

test("Quick look from the row menu, then from the name's button, sends preview_opened from each", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.get("*/projects/gb/networks/base", () => new Promise(() => {})),
	);
	const section = await openItem("Quick look");
	await screen.findByRole("dialog");
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

	// Act
	await userEvent.click(
		section.getByRole("button", { name: "Quick look at base" }),
	);

	// Assert
	await screen.findByRole("dialog");
	expect(track.mock.calls).toEqual([
		["preview_opened", { what: "network_quick_look", from: "row_menu" }],
		["preview_opened", { what: "network_quick_look", from: "button" }],
	]);
});
