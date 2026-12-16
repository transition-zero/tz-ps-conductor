import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getExportNetworkMockHandler,
	getGetExportMockHandler,
} from "@tz-ps-conductor/sdk/generated/exports/exports.msw";
import type {
	Network,
	NetworkExport,
	NetworkFileFormat,
	NetworkSummary,
	NetworkUpdate,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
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
	getGetFrameworkResponseMock,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	getGetRunResponseMock,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { handoverRefusal } from "@/features/drafts/draft-lock";
import {
	DRAFT_STORE,
	draftAccess,
	draftKey,
	draftLife,
	draftsSettled,
} from "@/features/drafts/store";
import { takeStarted } from "@/features/networks/use-export-tray";
import { captureDownloads } from "@/test/download";
import {
	abortIndexedDbCommits,
	heldIndexedDbRequests,
	holdIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	heardElsewhere as heardOnDrafts,
	takeOverElsewhere,
} from "@/test/other-tabs";
import { overviewReads } from "@/test/overview-reads";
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
import { anotherTab, holdElsewhere } from "@/test/web-locks";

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
		latest_run_status: null,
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
	overviewReads();
	// The set of exports this tab started lives in the module, past the store's reset.
	takeStarted("exp-1");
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
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: {
				is_available: false,
				reason: "configured",
				detail: "",
				allows_deletes: false,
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

test("a description confirmed while another tab takes the network over is not sent, and says why", async () => {
	// Arrange
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Great Britain in 20 zones." }),
	);
	const input = screen.getByRole("textbox", { name: "Description" });
	await userEvent.clear(input);
	await userEvent.type(input, "Twenty zones.");
	takeOverElsewhere("gb", "zonal");
	await waitFor(() =>
		expect(handoverRefusal("gb", "zonal")).toBe(
			"Another tab is taking over editing.",
		),
	);

	// Act
	await userEvent.type(input, "{Enter}");

	// Assert
	expect(await header().findByRole("alert")).toHaveTextContent(
		"Another tab is taking over editing.",
	);
	expect(sent).toEqual([]);
});

test("a description being typed when another tab takes the network over does not come back once this tab takes it back", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Great Britain in 20 zones." }),
	);
	await userEvent.type(
		screen.getByRole("textbox", { name: "Description" }),
		" More.",
	);
	let release = () => {};
	await act(async () => {
		void anotherTab()
			.locks.request(
				"conductor.draft/gb/zonal",
				{ steal: true },
				() =>
					new Promise<void>((resolve) => {
						release = resolve;
					}),
			)
			.catch(() => undefined);
	});
	await screen.findByText("Editing in another tab");

	// Act
	await act(async () => release());
	await waitFor(() =>
		expect(screen.queryByText("Editing in another tab")).toBeNull(),
	);

	// Assert
	expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
	expect(header().getByText("Great Britain in 20 zones.")).toBeVisible();
});

test("the Overview's header shows the network's name and description, and no actions", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal" }),
	).toBeVisible();
	expect(header().getByText("Great Britain in 20 zones.")).toBeVisible();
	expect(header().queryByRole("button", { name: /Make a copy/ })).toBeNull();
	expect(header().queryByRole("button", { name: /menu|actions/ })).toBeNull();
});

test("the title stays on one line, and the description keeps its line breaks", async () => {
	// Arrange
	current = { ...current, description: "Twenty zones.\nOne day." };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	const title = await screen.findByRole("button", { name: "zonal" });
	expect(title).toHaveClass("truncate", "whitespace-nowrap");
	expect(title).not.toHaveClass("whitespace-pre-line");
	expect(
		screen.getByRole("button", { name: /Twenty zones\.\s+One day\./ }),
	).toHaveClass("whitespace-pre-line");
});

test("a network without a description says so", async () => {
	// Arrange
	current = { ...current, description: "" };

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(await screen.findByText("No description.")).toBeVisible();
});

test("an earlier version's Overview reads that version and offers no actions and no editing", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal" }),
	).toBeVisible();
	expect(header().getByText("The first cut.")).toBeVisible();
	expect(header().queryByRole("button")).toBeNull();
	await userEvent.click(header().getByText("zonal"));
	expect(screen.queryByRole("textbox")).toBeNull();
});

test("a reader's Overview offers no rename and no description edit", async () => {
	// Arrange
	holdElsewhere("conductor.draft/gb/zonal");

	// Act
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Editing in another tab");

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal" }),
	).toBeVisible();
	await userEvent.click(header().getByText("zonal"));
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(header().queryByRole("button")).toBeNull();
});

test("an unknown version's Overview draws Not found", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name", ({ request }) =>
			new URL(request.url).searchParams.has("version")
				? problem(404, "/problems/version-not-found", "No such version.")
				: HttpResponse.json(current),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v9` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

const NEW_LOCK = "conductor.draft/gb/zonal-2030";

const lockHeld = async (name: string) =>
	((await navigator.locks.query()).held ?? []).some(
		(each) => each.name === name,
	);

// The generated handler answers only 200, and a name the server no longer has must
// answer 404, as the default handler's does.
function readOfZonal2030Held() {
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let enter = () => {};
	const entered = new Promise<void>((resolve) => {
		enter = resolve;
	});
	server.use(
		http.get("*/projects/:project/networks/:name", async ({ params }) => {
			if (params.name === "zonal-2030") {
				enter();
				await answered;
			}
			if (params.name !== current.name)
				return problem(404, "/problems/network-not-found", "No such network.");
			return HttpResponse.json(current);
		}),
	);
	return { entered, answer };
}

// A channel opened after the page's hears a message after it does, as channels hear one
// in the order they were opened.
function heardElsewhere(key: string, to: string) {
	const channel = new BroadcastChannel("conductor.drafts");
	return new Promise<void>((resolve) => {
		channel.onmessage = ({ data }) => {
			if (data?.key !== key || data?.to !== to) return;
			channel.close();
			resolve();
		};
	});
}

// A follow that lands on a name no tab holds draws the header before this tab's claim
// of it is granted, and the grant draws the header anew: an element found before then
// leaves the document.
const showsDescription = (text: string) =>
	waitFor(() => expect(screen.getByText(text)).toBeVisible());

test("a rename in place takes the new name's lock before it is sent", async () => {
	// Arrange
	let heldWhenSent: boolean | undefined;
	server.use(
		getUpdateNetworkMockHandler(async ({ request }) => {
			heldWhenSent = await lockHeld(NEW_LOCK);
			const data = await request.json();
			current = { ...current, ...data, version_id: "v3" };
			return current;
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("zonal-2030");

	// Assert
	await waitFor(() => expect(heldWhenSent).toBe(true));
});

test("a rename in place the server refuses lets the new name's lock go", async () => {
	// Arrange
	updateRefused(
		409,
		"/problems/network-exists",
		"gb already has a network named zonal-2030.",
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(await header().findByRole("alert")).toBeVisible();
	await waitFor(async () => expect(await lockHeld(NEW_LOCK)).toBe(false));
});

test("a rename in place onto a name another tab holds the lock of is not sent, and the title says so", async () => {
	// Arrange
	const sent = updateSucceeds();
	void anotherTab().locks.request(NEW_LOCK, () => new Promise<void>(() => {}));
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(await header().findByRole("alert")).toHaveTextContent(
		"Another tab has a network named zonal-2030 open, so this one was not renamed.",
	);
	expect(sent).toEqual([]);
	expect(screen.getByRole("textbox", { name: "Network name" })).toBeVisible();
});

test("a rename in place whose hold of the new name the browser will not fence is not sent, and the title says so", async () => {
	// Arrange
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	const stop = abortIndexedDbCommits();
	onTestFinished(stop);

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(await header().findByRole("alert")).toHaveTextContent(
		"This browser could not reserve the name zonal-2030, so the network was not renamed. Try again.",
	);
	expect(sent).toEqual([]);
});

test("renaming in place lands on the new name's URL", async () => {
	// Arrange
	const sent = updateSucceeds();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("zonal-2030");

	// Assert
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

// Renames the summary too, as the server does, so a list that reads again names the
// network as it is now.
function renameSucceeds() {
	const sent: Sent[] = [];
	server.use(
		getUpdateNetworkMockHandler(async ({ request, params }) => {
			const was = String(params.name);
			const data = await request.json();
			sent.push({
				ifMatch: request.headers.get("If-Match"),
				name: was,
				data,
			});
			current = { ...current, ...data, version_id: `v${sent.length + 2}` };
			summaries = summaries.map((item) =>
				item.name === was ? { ...item, name: current.name } : item,
			);
			return current;
		}),
	);
	return sent;
}

// Both network listings stop answering, so only what the rename wrote into the cache
// can name the network.
function listsStopAnswering() {
	server.use(
		http.get("*/projects/:project/networks", () => delay("infinite")),
		http.get("*/networks", () => delay("infinite")),
	);
}

async function openTheNetworkSwitcher(name: string) {
	await userEvent.click(
		await screen.findByRole("button", {
			name: `Network ${name}, switch network`,
		}),
	);
	return within(await screen.findByRole("menu"));
}

test("a rename names the network under its new name in the switch-network list", async () => {
	// Arrange
	renameSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	listsStopAnswering();

	// Act
	await renameTo("zonal-2030");
	await screen.findByText("Network renamed");

	// Assert
	const list = await openTheNetworkSwitcher("zonal-2030");
	expect(list.getByText("zonal-2030")).toBeVisible();
	expect(list.queryByText("zonal")).toBeNull();
});

test("a rename names the network under its new name in Home's Networks list", async () => {
	// Arrange
	renameSucceeds();
	const { router } = await renderWithRouter({ initialLocation: "/" });
	expect(await screen.findByRole("link", { name: "zonal" })).toBeVisible();
	await act(async () => {
		await router.navigate({ href: NETWORK });
	});
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	listsStopAnswering();

	// Act
	await renameTo("zonal-2030");
	await screen.findByText("Network renamed");
	await act(async () => {
		await router.navigate({ href: "/" });
	});

	// Assert
	expect(await screen.findByRole("link", { name: "zonal-2030" })).toBeVisible();
	expect(screen.queryByRole("link", { name: "zonal" })).toBeNull();
});

test("a list read in flight over a rename does not name the network as it was", async () => {
	// Arrange
	renameSucceeds();
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	// The page the server held when the read started, which it answers after the rename.
	const asRead = page(summaries);
	let reads = 0;
	server.use(
		getListNetworksMockHandler(async () => {
			reads += 1;
			if (reads > 1) return page(summaries);
			await held;
			return asRead;
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });

	// Act
	await renameTo("zonal-2030");
	await screen.findByText("Network renamed");
	await act(async () => {
		answer();
		await held;
	});

	// Assert
	const list = await openTheNetworkSwitcher("zonal-2030");
	expect(list.getByText("zonal-2030")).toBeVisible();
	expect(list.queryByText("zonal")).toBeNull();
});

test("the switch-network list keeps the old name until the draft has moved", async () => {
	// Arrange
	const sent: string[] = [];
	// Held from inside the handler: a hold taken earlier stops the rename's own
	// reservation, which writes before the rename is sent.
	let release = () => {};
	server.use(
		getUpdateNetworkMockHandler(async ({ request }) => {
			const data = await request.json();
			release = holdIndexedDbWrites();
			onTestFinished(release);
			current = { ...current, ...data, version_id: "v3" };
			sent.push(String(current.name));
			return current;
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	listsStopAnswering();

	// Act
	await renameTo("zonal-2030");

	// Assert
	await waitFor(() => expect(sent).toEqual(["zonal-2030"]));
	await waitFor(() => expect(heldIndexedDbRequests()).toBeGreaterThan(0));
	// The crumb names the name being saved, so the trigger carries the new name while
	// the rows still carry the old one.
	const held = await openTheNetworkSwitcher("zonal-2030");
	expect(held.getByText("zonal")).toBeVisible();
	expect(held.queryByText("zonal-2030")).toBeNull();
	await userEvent.keyboard("{Escape}");
	release();
	const list = await openTheNetworkSwitcher("zonal-2030");
	expect(await list.findByText("zonal-2030")).toBeVisible();
});

// The copy panel reads every network a page at a time, under the same path.
async function openTheCopyPanel() {
	server.use(
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", {
			name: "More ways to create a network",
		}),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Copy a network\u2026" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	return within(await dialog.findByRole("group", { name: "Network to copy" }));
}

test("a rename names the network under its new name in the copy panel", async () => {
	// Arrange
	renameSucceeds();
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const before = await openTheCopyPanel();
	expect(await before.findByRole("button", { name: /zonal/ })).toBeVisible();
	await userEvent.keyboard("{Escape}");
	await act(async () => {
		await router.navigate({ href: NETWORK });
	});
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	listsStopAnswering();

	// Act
	await renameTo("zonal-2030");
	await screen.findByText("Network renamed");

	// Assert
	await act(async () => {
		await router.navigate({ href: "/" });
	});
	const after = await openTheCopyPanel();
	expect(
		await after.findByRole("button", { name: /zonal-2030/ }),
	).toBeVisible();
	expect(after.queryByRole("button", { name: /zonal(?!-2030)/ })).toBeNull();
});

test("a rename that returns does not drop the name another rename is saving", async () => {
	// Arrange
	const networks: Record<string, Network> = {
		zonal: current,
		solved: { ...current, name: "solved", description: "Solved." },
	};
	const held: Record<string, () => void> = {};
	const release = (name: string) => {
		const answer = held[name];
		if (answer === undefined) throw new Error(`${name} is not held`);
		answer();
	};
	server.use(
		http.get("*/projects/:project/networks/:name", ({ params }) => {
			const found = networks[String(params.name)];
			return found
				? HttpResponse.json(found)
				: problem(404, "/problems/network-not-found", "No such network.");
		}),
		getUpdateNetworkMockHandler(async ({ request, params }) => {
			const was = String(params.name);
			const data = await request.json();
			await new Promise<void>((resolve) => {
				held[was] = resolve;
			});
			const saved = { ...networks[was], ...data, version_id: "v3" } as Network;
			delete networks[was];
			networks[String(saved.name)] = saved;
			return saved;
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	await renameTo("zonal-2030");
	await waitFor(() => expect(held.zonal).toBeDefined());
	await act(async () => {
		await router.navigate({ href: "/projects/gb/networks/solved" });
	});
	await screen.findByRole("heading", { level: 1, name: "solved" });
	await userEvent.click(await screen.findByRole("button", { name: "solved" }));
	const input = screen.getByRole("textbox", { name: "Network name" });
	await userEvent.clear(input);
	await userEvent.type(input, "solved-2030{Enter}");
	await waitFor(() => expect(held.solved).toBeDefined());

	// Act
	await act(async () => {
		release("zonal");
	});
	await screen.findByText("Network renamed");

	// Assert
	expect(
		screen.getByRole("button", {
			name: "Network solved-2030, switch network",
		}),
	).toBeVisible();
	await act(async () => {
		release("solved");
	});
	await screen.findByRole("heading", { level: 1, name: "solved-2030" });
});

test("the network crumb names the new name while the rename is saved", async () => {
	// Arrange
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
	await screen.findByRole("heading", { level: 1, name: "zonal" });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(
		await screen.findByRole("button", {
			name: "Network zonal-2030, switch network",
		}),
	).toBeVisible();
	await act(async () => answer());
	expect(await screen.findByText("Network renamed")).toBeVisible();
});

test("a refused rename names the network as it is in the network crumb", async () => {
	// Arrange
	updateRefused(409, "/problems/network-exists", "That name is taken.");
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(
		await screen.findByText(
			"A network named zonal-2030 already exists in this project.",
		),
	).toBeVisible();
	expect(
		screen.getByRole("button", { name: "Network zonal, switch network" }),
	).toBeVisible();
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
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFTED);
	updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	expect(
		await screen.findByRole("button", {
			name: "V2 · Draft · 1 change, open versions",
		}),
	).toBeVisible();

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal-2030" }),
	).toBeVisible();
	expect(
		await screen.findByRole("button", {
			name: "V2 · Draft · 1 change, open versions",
		}),
	).toBeVisible();
	await act(async () => draftsSettled());
	expect(storedDraft("zonal-2030")).toMatchObject(DRAFTED);
	expect(storedDraft("zonal")).toBeUndefined();
	expect(current.version_id).not.toBe("v2");
});

// The rename's version is made on the one the PATCH found current.
function renameVersionOn(parent: string) {
	server.use(
		getGetNetworkVersionMockHandler(({ params }) => ({
			...version(String(params.versionId), Number(params.versionId.slice(1))),
			parent_version_id: params.versionId === "v3" ? parent : null,
		})),
	);
}

test("renaming in place moves a draft made on the version it renamed onto the rename's version, so it is not stale", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFTED);
	updateSucceeds();
	renameVersionOn("v2");
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", {
		name: "V2 · Draft · 1 change, open versions",
	});

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal-2030" }),
	).toBeVisible();
	await act(async () => draftsSettled());
	expect(storedDraft("zonal-2030")).toMatchObject({
		...DRAFTED,
		baseVersion: "v3",
	});
	expect(
		await screen.findByRole("button", {
			name: "V3 · Draft · 1 change, open versions",
		}),
	).toBeVisible();
	expect(screen.queryByRole("region", { name: "Draft behind" })).toBeNull();
});

test("renaming in place leaves a draft made on an earlier version than the one it renamed stale", async () => {
	// Arrange
	const behind = { ...DRAFTED, baseVersion: "v1" };
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), behind);
	updateSucceeds();
	renameVersionOn("v2");
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(
		await screen.findByRole("region", { name: "Draft behind" }),
	).toBeVisible();
	await act(async () => draftsSettled());
	expect(storedDraft("zonal-2030")).toMatchObject(behind);
});

test("renaming onto a name that already holds a draft keeps both drafts where they were", async () => {
	// Arrange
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

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal-2030" }),
	).toBeVisible();
	await act(async () => draftsSettled());
	expect(storedDraft("zonal-2030")).toEqual(theirs);
	expect(storedDraft("zonal")).toEqual(DRAFTED);
});

test("a new network under a renamed one's old name does not show the renamed one's run", async () => {
	// Arrange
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
	await screen.findByText("Network renamed");
	renamed = true;
	current = { ...current, name: "zonal", version_id: "v1" };

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "gb", name: "zonal" },
		}),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "zonal" }),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Cancel solve" })).toBeNull();
});

test("a rename that lands after the person has left keeps them where they went", async () => {
	// Arrange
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

	// Act
	await userEvent.click(screen.getByRole("link", { name: "Conductor" }));
	await waitFor(() => expect(router.state.location.pathname).toBe("/"));
	await act(async () => answer());

	// Assert
	expect(await screen.findByText("Network renamed")).toBeVisible();
	expect(router.state.location.pathname).toBe("/");
});

test("a rename that lands after the person has left lets the new name's lock go", async () => {
	// Arrange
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

	// Act
	await act(async () => answer());

	// Assert
	expect(await screen.findByText("Network renamed")).toBeVisible();
	expect(await lockHeld(NEW_LOCK)).toBe(false);
});

test("a reader that follows a rename away and back shows the network as the server has it now", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const { router, queryClient } = await renderWithRouter({
		initialLocation: NETWORK,
	});
	expect(await screen.findByText("Great Britain in 20 zones.")).toBeVisible();
	queryClient.setQueryData(getGetNetworkQueryKey("gb", "zonal-2030"), {
		...current,
		name: "zonal-2030",
		description: "Read before the rename.",
	});
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	current = { ...current, name: "zonal-2030", description: "Renamed once." };
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2030",
		),
	);
	await showsDescription("Renamed once.");
	const evicted =
		queryClient.getQueryData(getGetNetworkQueryKey("gb", "zonal")) ===
		undefined;

	// Act
	current = { ...current, name: "zonal", description: "Renamed back." };
	other.postMessage({ kind: "renamed", key: "gb/zonal-2030", to: "zonal" });

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe(NETWORK));
	expect(await screen.findByText("Renamed back.")).toBeVisible();
	expect(evicted).toBe(true);
});

test("a reader that follows a rename reads the project's networks again", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const { router, queryClient } = await renderWithRouter({
		initialLocation: NETWORK,
	});
	await screen.findByText("Great Britain in 20 zones.");
	const lists = [getListAllNetworksQueryKey(), getListNetworksQueryKey("gb")];
	for (const queryKey of lists)
		await queryClient.fetchQuery({ queryKey, queryFn: () => page(summaries) });
	const before = lists.map(
		(queryKey) => queryClient.getQueryState(queryKey)?.dataUpdatedAt,
	);
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	current = { ...current, name: "zonal-2030" };

	// Act
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2030",
		),
	);
	lists.forEach((queryKey, i) => {
		const state = queryClient.getQueryState(queryKey);
		expect(
			state?.isInvalidated || (state?.dataUpdatedAt ?? 0) > (before[i] ?? 0),
		).toBe(true);
	});
});

test("a rename names the network under its new name in Home's recent runs", async () => {
	// Arrange
	renameSucceeds();
	server.use(
		getListRunsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("network")) return page([]);
			return page([
				getGetRunResponseMock({
					id: "r1",
					status: "succeeded",
					warnings: [],
					started_at: new Date().toISOString(),
					network: { project: "gb", name: current.name, version_id: "v2" },
					is_network_absent: false,
				}),
			]);
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const was = await screen.findByRole("link", { name: /Succeeded/ });
	expect(was.getAttribute("href")).toContain("/networks/zonal/solve");
	await act(async () => {
		await router.navigate({ href: NETWORK });
	});
	await screen.findByRole("heading", { level: 1, name: "zonal" });

	// Act
	await renameTo("zonal-2030");
	await screen.findByText("Network renamed");
	await act(async () => {
		await router.navigate({ href: "/" });
	});

	// Assert
	const card = await screen.findByRole("link", { name: /Succeeded/ });
	expect(card).toHaveTextContent("zonal-2030");
	expect(card.getAttribute("href")).toContain("/networks/zonal-2030/solve");
});

test("a reader that follows a rename names the network's new name in Home's recent runs", async () => {
	// Arrange
	server.use(
		getListRunsMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("network")) return page([]);
			return page([
				getGetRunResponseMock({
					id: "r1",
					status: "succeeded",
					warnings: [],
					started_at: new Date().toISOString(),
					network: { project: "gb", name: current.name, version_id: "v2" },
					is_network_absent: false,
				}),
			]);
		}),
	);
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const { router } = await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("link", { name: /Succeeded/ });
	await act(async () => {
		await router.navigate({ href: NETWORK });
	});
	await screen.findByText("Great Britain in 20 zones.");
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	current = { ...current, name: "zonal-2030" };

	// Act
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2030",
		),
	);
	await act(async () => {
		await router.navigate({ href: "/" });
	});

	// Assert
	const card = await screen.findByRole("link", { name: /Succeeded/ });
	expect(card).toHaveTextContent("zonal-2030");
	expect(card.getAttribute("href")).toContain("/networks/zonal-2030/solve");
});

test("a reader that follows a rename drops the old name's runs and reads the new name's", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const { router, queryClient } = await renderWithRouter({
		initialLocation: NETWORK,
	});
	await screen.findByText("Great Britain in 20 zones.");
	const runsOf = (network: string) =>
		getListRunsQueryKey({ project: "gb", network });
	for (const network of ["zonal", "zonal-2030"])
		await queryClient.fetchQuery({
			queryKey: runsOf(network),
			queryFn: () => page([]),
		});
	const before = queryClient.getQueryState(runsOf("zonal-2030"))?.dataUpdatedAt;
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	current = { ...current, name: "zonal-2030" };

	// Act
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2030",
		),
	);
	await waitFor(() =>
		expect(queryClient.getQueryData(runsOf("zonal"))).toBeUndefined(),
	);
	const state = queryClient.getQueryState(runsOf("zonal-2030"));
	expect(
		state?.isInvalidated || (state?.dataUpdatedAt ?? 0) > (before ?? 0),
	).toBe(true);
});

test("closing the tab while a rename in place is sent asks first", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let sent = false;
	server.use(
		getUpdateNetworkMockHandler(async ({ request }) => {
			const data = await request.json();
			sent = true;
			await answered;
			current = { ...current, ...data, version_id: "v3" };
			return current;
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");
	await waitFor(() => expect(sent).toBe(true));
	const leaving = new Event("beforeunload", { cancelable: true });

	// Act
	window.dispatchEvent(leaving);

	// Assert
	expect(leaving.defaultPrevented).toBe(true);
	await act(async () => answer());
	expect(await screen.findByText("Network renamed")).toBeVisible();
});

test("a rename followed by a page since left does not move a later visit to the old name", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const read = readOfZonal2030Held();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Great Britain in 20 zones.");
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await read.entered;
	await userEvent.click(screen.getByRole("link", { name: "Conductor" }));
	await waitFor(() => expect(router.state.location.pathname).toBe("/"));
	// The location moves before the page goes.
	await waitFor(() =>
		expect(screen.queryByText("Great Britain in 20 zones.")).toBeNull(),
	);
	await act(async () => router.navigate({ href: NETWORK }));
	await screen.findByText("Great Britain in 20 zones.");

	// Act
	await act(async () => read.answer());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(router.state.location.pathname).toBe(NETWORK);
});

test("a reader that leaves while it follows a rename reads no name the network is renamed to after", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const read = readOfZonal2030Held();
	const asked: string[] = [];
	server.use(
		http.get("*/projects/:project/networks/:name", ({ params }) => {
			asked.push(String(params.name));
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Great Britain in 20 zones.");
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	current = { ...current, name: "zonal-2030" };
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await read.entered;
	await userEvent.click(screen.getByRole("link", { name: "Conductor" }));
	await waitFor(() => expect(router.state.location.pathname).toBe("/"));
	// The location moves before the page goes.
	await waitFor(() =>
		expect(screen.queryByText("Great Britain in 20 zones.")).toBeNull(),
	);
	current = { ...current, name: "zonal-2040" };
	const heard = heardElsewhere("gb/zonal-2030", "zonal-2040");
	other.postMessage({
		kind: "renamed",
		key: "gb/zonal-2030",
		to: "zonal-2040",
	});
	await heard;

	// Act
	await act(async () => read.answer());
	await new Promise((resolve) => setTimeout(resolve, 50));

	// Assert
	expect(asked).not.toContain("zonal-2040");
	expect(router.state.location.pathname).toBe("/");
});

test("a reader that follows a rename renamed again while it reads lands on the latest name", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const read = readOfZonal2030Held();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Great Britain in 20 zones.");
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	current = { ...current, name: "zonal-2030" };
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await read.entered;
	current = { ...current, name: "zonal-2040", description: "Renamed twice." };
	const heard = heardElsewhere("gb/zonal-2030", "zonal-2040");
	other.postMessage({
		kind: "renamed",
		key: "gb/zonal-2030",
		to: "zonal-2040",
	});
	await heard;

	// Act
	await act(async () => read.answer());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2040",
		),
	);
	await showsDescription("Renamed twice.");
});

test("a reader that follows a rename ignores a rename of another network made since under a name on the way", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const read = readOfZonal2030Held();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Great Britain in 20 zones.");
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await read.entered;
	current = { ...current, name: "zonal-2040" };
	const heard = heardElsewhere("gb/zonal-2030", "unrelated");
	for (const to of ["zonal-2040", "unrelated"])
		other.postMessage({ kind: "renamed", key: "gb/zonal-2030", to });
	await heard;

	// Act
	await act(async () => read.answer());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2040",
		),
	);
});

test("a reader that follows a rename ignores a rename of another network made since under its own old name", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const read = readOfZonal2030Held();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Great Britain in 20 zones.");
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	current = { ...current, name: "zonal-2030" };
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await read.entered;
	const heard = heardElsewhere("gb/zonal", "unrelated");
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "unrelated" });
	await heard;
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Act
	await act(async () => read.answer());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2030",
		),
	);
});

test("a reader whose network is renamed away and back while it reads becomes the writer once the writer's tab closes", async () => {
	// Arrange
	let close = () => {};
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() =>
			new Promise<void>((resolve) => {
				close = resolve;
			}),
	);
	const read = readOfZonal2030Held();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Editing in another tab");
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await read.entered;
	const heard = heardElsewhere("gb/zonal-2030", "zonal");
	other.postMessage({ kind: "renamed", key: "gb/zonal-2030", to: "zonal" });
	await heard;
	await act(async () => read.answer());

	// Act
	await act(async () => close());

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("Editing in another tab")).toBeNull(),
	);
	expect(router.state.location.pathname).toBe(NETWORK);
});

test("a reader that follows a rename renamed away, back and away again while it reads lands on the latest name", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const read = readOfZonal2030Held();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Great Britain in 20 zones.");
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	current = { ...current, name: "zonal-2030" };
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await read.entered;
	current = {
		...current,
		name: "zonal-2050",
		description: "Renamed four times.",
	};
	const heard = heardElsewhere("gb/zonal-2030", "zonal-2050");
	for (const [from, to] of [
		["zonal-2030", "zonal-2040"],
		["zonal-2040", "zonal-2030"],
		["zonal-2030", "zonal-2050"],
	])
		other.postMessage({ kind: "renamed", key: `gb/${from}`, to });
	await heard;

	// Act
	await act(async () => read.answer());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2050",
		),
	);
	await showsDescription("Renamed four times.");
});

test("a reader that follows a rename renamed away, back and away again to the same name while it reads lands there", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	const read = readOfZonal2030Held();
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Great Britain in 20 zones.");
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	current = { ...current, name: "zonal-2030" };
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await read.entered;
	current = { ...current, name: "zonal-2040", description: "Renamed back." };
	other.postMessage({
		kind: "renamed",
		key: "gb/zonal-2030",
		to: "zonal-2040",
	});
	other.postMessage({
		kind: "renamed",
		key: "gb/zonal-2040",
		to: "zonal-2030",
	});
	const heard = heardElsewhere("gb/zonal-2030", "zonal-2040");
	other.postMessage({
		kind: "renamed",
		key: "gb/zonal-2030",
		to: "zonal-2040",
	});
	await heard;

	// Act
	await act(async () => read.answer());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2040",
		),
	);
	await showsDescription("Renamed back.");
});

test("a reader that follows a rename renamed away and back while it reads shows the network as the server has it now", async () => {
	// Arrange
	void anotherTab().locks.request(
		"conductor.draft/gb/zonal",
		() => new Promise<void>(() => {}),
	);
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let enter = () => {};
	const entered = new Promise<void>((resolve) => {
		enter = resolve;
	});
	let held = false;
	server.use(
		http.get("*/projects/:project/networks/:name", async ({ params }) => {
			if (params.name !== current.name)
				return problem(404, "/problems/network-not-found", "No such network.");
			const then = current;
			if (params.name === "zonal-2030" && !held) {
				held = true;
				enter();
				await answered;
			}
			return HttpResponse.json(then);
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByText("Great Britain in 20 zones.");
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	current = { ...current, name: "zonal-2030", description: "Renamed once." };
	other.postMessage({ kind: "renamed", key: "gb/zonal", to: "zonal-2030" });
	await entered;
	current = { ...current, description: "Renamed away and back." };
	other.postMessage({
		kind: "renamed",
		key: "gb/zonal-2030",
		to: "zonal-2040",
	});
	const heard = heardElsewhere("gb/zonal-2040", "zonal-2030");
	other.postMessage({
		kind: "renamed",
		key: "gb/zonal-2040",
		to: "zonal-2030",
	});
	await heard;

	// Act
	await act(async () => answer());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2030",
		),
	);
	await showsDescription("Renamed away and back.");
});

test("typing in the title after the lock refused a rename clears the refusal", async () => {
	// Arrange
	updateSucceeds();
	void anotherTab().locks.request(NEW_LOCK, () => new Promise<void>(() => {}));
	await renderWithRouter({ initialLocation: NETWORK });
	const input = await renameTo("zonal-2030");
	expect(await header().findByRole("alert")).toBeVisible();

	// Act
	await userEvent.type(input, "1");

	// Assert
	expect(header().queryByRole("alert")).toBeNull();
	expect(input).not.toHaveAttribute("aria-invalid", "true");
});

test("a rename the server saves under another name moves the draft there, and lets the asked name's lock go", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFT);
	server.use(
		getUpdateNetworkMockHandler(async ({ request }) => {
			const data = await request.json();
			current = {
				...current,
				...data,
				name: `${data.name}-saved`,
				version_id: "v3",
			};
			return current;
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: /Draft · 1 change/ });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(await screen.findByText("Network renamed")).toBeVisible();
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb(
			"conductor",
			DRAFT_STORE,
			draftKey("gb", "zonal-2030-saved"),
		),
	).toMatchObject({ entries: DRAFT.entries });
	expect(await lockHeld(NEW_LOCK)).toBe(false);
});

test("a rename saved by moving to another tab of the network lands on that tab under the new name", async () => {
	// Arrange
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

	// Act
	await userEvent.click(screen.getByRole("link", { name: "Map" }));
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(`${NETWORK}/map`),
	);
	await act(async () => answer());

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/gb/networks/zonal-2030/map",
		),
	);
	expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
});

test("a rename that lands while the person is on another tab keeps its search and hash", async () => {
	// Arrange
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

	// Act
	await act(async () => router.navigate({ href: `${NETWORK}/map?x=1#rows` }));
	await act(async () => answer());

	// Assert
	await waitFor(() =>
		expect(router.state.location.href).toBe(
			"/projects/gb/networks/zonal-2030/map?x=1#rows",
		),
	);
});

test("a project that is gone draws Not found", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks", () =>
			problem(404, "/problems/project-not-found", "No such project."),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("a failed read of the network with nothing to show raises the error", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problem(500, "/problems/internal", "The stored network cannot be read."),
		),
	);

	const reported = vi.spyOn(console, "error").mockImplementation(() => {});
	onTestFinished(() => reported.mockRestore());
	const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
	onTestFinished(() => warned.mockRestore());

	// Act
	await act(async () =>
		queryClient.resetQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("heading", { level: 1, name: "zonal" }),
		).toBeNull(),
	);
	expect(
		screen.getByRole("heading", { name: "This page could not be loaded" }),
	).toBeVisible();
	expect(screen.getByText("The stored network cannot be read.")).toBeVisible();
	expect(reported).toHaveBeenCalledWith(
		expect.objectContaining({ message: "Request failed with status 500" }),
		expect.anything(),
	);
});

test("an edit refused on one network does not follow the person to another", async () => {
	// Arrange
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

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "gb", name: "solved" },
		}),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "solved" }),
	).toBeVisible();
	expect(header().queryByRole("alert")).toBeNull();
	expect(screen.queryByRole("textbox")).toBeNull();
});

test("the tab bar's Rename… opens the title for editing, and its save is guarded on the version it opened at", async () => {
	// Arrange
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);

	// Assert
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
	// Arrange
	const sent = updateSucceeds();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);

	// Assert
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
	// Arrange
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await screen.findByRole("button", { name: "zonal" }));

	// Act
	await userEvent.type(
		screen.getByRole("textbox", { name: "Network name" }),
		"-x{Escape}",
	);

	// Assert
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
		// Arrange
		updateRefused(status, type, detail);
		await renderWithRouter({ initialLocation: NETWORK });

		// Act
		await renameTo("solved-x");

		// Assert
		expect(await header().findByRole("alert")).toHaveTextContent(
			shown.replace("solved", "solved-x"),
		);
		expect(
			await screen.findByRole("textbox", { name: "Network name" }),
		).toHaveValue("solved-x");
	},
);

test.each([
	[409, "/problems/version-conflict"],
	[412, "/problems/precondition-failed"],
])(
	"a rename refused with %i says the network changed and offers Reload",
	async (status, type) => {
		// Arrange
		updateRefused(status, type, "Stale.");
		await renderWithRouter({ initialLocation: NETWORK });

		// Act
		await renameTo("zonal-2030");

		// Assert
		const alert = await header().findByRole("alert");
		expect(alert).toHaveTextContent("zonal changed since you opened it.");
		expect(within(alert).getByRole("button", { name: "Reload" })).toBeVisible();
		expect(
			await screen.findByRole("textbox", { name: "Network name" }),
		).toHaveValue("zonal-2030");
	},
);

test("Reload reads the network again, and the next save is guarded on the version it read", async () => {
	// Arrange
	const refused = updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");
	const alert = await header().findByRole("alert");
	current = { ...current, version_id: "v7" };
	const sent = updateSucceeds();

	// Act
	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));
	await waitFor(() => expect(header().queryByRole("alert")).toBeNull());
	await userEvent.type(
		screen.getByRole("textbox", { name: "Network name" }),
		"{Enter}",
	);

	// Assert
	expect(refused).toHaveLength(1);
	await waitFor(() =>
		expect(sent).toEqual([
			{ ifMatch: '"v7"', name: "zonal", data: { name: "zonal-2030" } },
		]),
	);
});

test("Reload keeps the draft and shows what the name now reads beside it", async () => {
	// Arrange
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");
	const alert = await header().findByRole("alert");
	current = { ...current, version_id: "v7" };

	// Act
	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	expect(await header().findByText("Now reads: zonal")).toBeVisible();
	expect(screen.getByRole("textbox", { name: "Network name" })).toHaveValue(
		"zonal-2030",
	);
});

test("Reload keeps the description's draft and shows what it now reads beside it", async () => {
	// Arrange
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

	// Act
	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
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

test("editing the title shows no save hint under it", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "zonal" }));

	// Assert
	expect(screen.getByRole("textbox", { name: "Network name" })).toBeVisible();
	expect(header().queryByText("Enter to save · Esc to cancel")).toBeNull();
});

test("Reload reads the network once", async () => {
	// Arrange
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");
	const alert = await header().findByRole("alert");
	const reads = networkReads;

	// Act
	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));
	await waitFor(() => expect(header().queryByRole("alert")).toBeNull());
	await new Promise((resolve) => setTimeout(resolve, 50));

	// Assert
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
		// Arrange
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

		// Act
		await act(async () => release());
		await waitFor(() => expect(answered).toBe(true));
		await new Promise((resolve) => setTimeout(resolve, 50));

		// Assert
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
	// Arrange
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("Solved");

	// Assert
	expect(await header().findByRole("alert")).toHaveTextContent(
		"A network named Solved already exists in this project.",
	);
	expect(screen.getByRole("textbox", { name: "Network name" })).toHaveValue(
		"Solved",
	);
	expect(sent).toEqual([]);
});

test("a name a network cannot take is refused as it is typed", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(await screen.findByRole("button", { name: "zonal" }));

	// Act
	await userEvent.type(
		screen.getByRole("textbox", { name: "Network name" }),
		"/x",
	);

	// Assert
	expect(await header().findByRole("alert")).toHaveTextContent(
		"A name cannot contain /, ? or #",
	);
});

test("a new description is saved on the version it was opened at, and still shown once the network is read again", async () => {
	// Arrange
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	const reads = networkReads;
	const heard = heardOnDrafts();

	// Act
	await describeAs("Twenty zones, one day.");

	// Assert
	await waitFor(() => expect(networkReads).toBeGreaterThan(reads));
	expect(heard).toContainEqual({ kind: "saved", key: "gb/zonal" });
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
	// Arrange
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Great Britain in 20 zones." }),
	);
	const description = screen.getByRole("textbox", { name: "Description" });
	await userEvent.clear(description);
	await userEvent.type(description, "Twenty zones.");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "zonal" }));
	await waitFor(() => expect(sent).toHaveLength(1));
	await waitFor(() =>
		expect(header().getByText("Twenty zones.")).toBeVisible(),
	);
	const input = screen.getByRole("textbox", { name: "Network name" });
	await userEvent.clear(input);
	await userEvent.type(input, "zonal-2030{Enter}");

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent).toEqual([
		{ ifMatch: '"v2"', name: "zonal", data: { description: "Twenty zones." } },
		{ ifMatch: '"v3"', name: "zonal", data: { name: "zonal-2030" } },
	]);
});

test("a description opened while a rename is saved keeps its draft, and is guarded on the version the rename saved", async () => {
	// Arrange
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

	// Act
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

	// Assert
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
	// Arrange
	const sent = updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await userEvent.click(
		await screen.findByRole("button", { name: "Great Britain in 20 zones." }),
	);
	const input = screen.getByRole("textbox", { name: "Description" });

	// Act
	await userEvent.type(input, "{Shift>}{Enter}{/Shift}Second line");

	// Assert
	expect(input).toHaveValue("Great Britain in 20 zones.\nSecond line");
	expect(sent).toEqual([]);
});

test("a description saved over a stale version says the network changed, offers Reload and keeps the draft", async () => {
	// Arrange
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await describeAs("Twenty zones.");

	// Assert
	const alert = await header().findByRole("alert");
	expect(alert).toHaveTextContent("zonal changed since you opened it.");
	expect(within(alert).getByRole("button", { name: "Reload" })).toBeVisible();
	expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue(
		"Twenty zones.",
	);
});

test("a description refused for another reason shows the server's detail", async () => {
	// Arrange
	updateRefused(
		503,
		"/problems/storage-unavailable",
		"The server cannot write to its storage.",
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await describeAs("Twenty zones.");

	// Assert
	expect(await header().findByRole("alert")).toHaveTextContent(
		"The server cannot write to its storage.",
	);
});

test("typing in the description clears its refusal", async () => {
	// Arrange
	updateRefused(
		503,
		"/problems/storage-unavailable",
		"The server cannot write to its storage.",
	);
	await renderWithRouter({ initialLocation: NETWORK });
	await describeAs("Twenty zones.");
	await header().findByRole("alert");

	// Act
	await userEvent.type(
		screen.getByRole("textbox", { name: "Description" }),
		"!",
	);

	// Assert
	expect(header().queryByRole("alert")).toBeNull();
});

test("a description save refreshes the network and its versions, not another project's networks", async () => {
	// Arrange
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

	// Act
	await describeAs("Twenty zones, one day.");

	// Assert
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
		// Arrange
		await renderWithRouter({ initialLocation: path });

		// Act
		await userEvent.click(
			await header().findByRole("button", { name: "More" }),
		);

		// Assert
		expect(header().getByRole("button", { name: "Less" })).toBeVisible();
	}),
);

test("More is hidden while the description is being edited", () =>
	withTallText(async () => {
		// Arrange
		await renderWithRouter({ initialLocation: NETWORK });
		await header().findByRole("button", { name: "More" });

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Great Britain in 20 zones." }),
		);

		// Assert
		expect(screen.getByRole("textbox", { name: "Description" })).toBeVisible();
		expect(header().queryByRole("button", { name: "More" })).toBeNull();
	}));

test("a description that fits in two lines offers no More", async () => {
	// Act
	await renderWithRouter({ initialLocation: NETWORK });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Great Britain in 20 zones." }),
	).toBeVisible();
	expect(header().queryByRole("button", { name: "More" })).toBeNull();
});

test("a network deleted elsewhere draws Not found when its Overview reads it again", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("heading", { level: 1, name: "zonal" });
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problem(404, "/problems/network-not-found", "No such network."),
		),
	);

	// Act
	await act(async () => queryClient.invalidateQueries());

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("Reload that finds the network gone draws Not found", async () => {
	// Arrange
	updateRefused(412, "/problems/precondition-failed", "Stale.");
	await renderWithRouter({ initialLocation: NETWORK });
	await renameTo("zonal-2030");
	const alert = await header().findByRole("alert");
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problem(404, "/problems/network-not-found", "No such network."),
		),
	);

	// Act
	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("Reload that fails shows the problem's detail under the field, and still offers Reload", async () => {
	// Arrange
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

	// Act
	await userEvent.click(within(alert).getByRole("button", { name: "Reload" }));

	// Assert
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
	// Arrange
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

	// Act
	await confirmDelete();

	// Assert
	expect(await screen.findByText("Deleted zonal")).toBeVisible();
	expect(router.state.location.pathname).toBe("/");
	expect(path).toBe("/");
	expect(deleted).toBe(true);
});

test("Delete reads the run list the Activity tray keys on a limit alone", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	queryClient.setQueryData(getListRunsQueryKey({ limit: 200 }), {
		items: [],
		total: 0,
		limit: 200,
		offset: 0,
	});
	const order: string[] = [];
	server.use(
		getDeleteNetworkMockHandler(() => {
			order.push("delete");
		}),
		getListRunsMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("limit") === "200")
				order.push("tray");
			return { items: [], total: 0, limit: 200, offset: 0 };
		}),
	);

	// Act
	await confirmDelete();

	// Assert
	expect(await screen.findByText("Deleted zonal")).toBeVisible();
	// After the delete, so the tray cannot answer from what it cached before it.
	await waitFor(() => expect(order).toContain("tray"));
	expect(order.indexOf("tray")).toBeGreaterThan(order.indexOf("delete"));
});

test("a network reopened while its delete is in flight draws Not found once the delete lands", async () => {
	// Arrange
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
	await act(async () => router.navigate({ href: NETWORK }));
	await screen.findByRole("heading", { level: 1, name: "zonal" });

	// Act
	await act(async () => answer());

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("Delete confirmed while another tab takes the network over is not sent, and its dialog closes once it has", async () => {
	// Arrange
	let deletes = 0;
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	server.use(
		getDeleteNetworkMockHandler(() => {
			deletes += 1;
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete zonal?" }),
	);
	const finish = takeOverElsewhere("gb", "zonal");
	await waitFor(() =>
		expect(handoverRefusal("gb", "zonal")).toBe(
			"Another tab is taking over editing.",
		),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(
		await dialog.findByText("Another tab is taking over editing."),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(NETWORK);
	finish();
	await screen.findByText("Editing in another tab");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Delete zonal?" })).toBeNull(),
	);
	expect(deletes).toBe(0);
});

test("a Delete opened on one network closes when the tab moves to another it writes, and deletes nothing", async () => {
	// Arrange
	const other = { ...current, name: "solved", description: "Solved." };
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			params.name === "solved" ? other : current,
		),
	);
	const deleted: string[] = [];
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			deleted.push(String(params.name));
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete…" }),
	);
	await screen.findByRole("dialog", { name: "Delete zonal?" });

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "gb", name: "solved" },
		}),
	);
	await waitFor(() => expect(draftAccess("gb", "solved")).toBe("writer"));
	const open = screen.queryByRole("dialog", { name: /^Delete .*\?$/ });
	if (open !== null)
		await userEvent.click(within(open).getByRole("button", { name: "Delete" }));

	// Assert
	expect(screen.queryByRole("dialog", { name: /^Delete .*\?$/ })).toBeNull();
	expect(deleted).toEqual([]);
});

test("Delete… is disabled while a rename is being saved", async () => {
	// Arrange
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

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Network menu" }));

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Delete…" }),
	).toHaveAttribute("aria-disabled", "true");
	await act(async () => answer());
});

test("a delete answered 404 counts as deleted", async () => {
	// Arrange
	server.use(
		http.delete(`*${NETWORK}`, () =>
			problem(404, "/problems/network-not-found", "No such network."),
		),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await confirmDelete();

	// Assert
	expect(await screen.findByText("Deleted zonal")).toBeVisible();
});

test("a delete answered 503 says it could not delete, and Home lists the network again", async () => {
	// Arrange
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

	// Act
	await confirmDelete();

	// Assert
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
	// Arrange
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	const dialog = await tabBarMakeACopy();

	// Assert
	expect(await dialog.findByLabelText("From version")).toHaveTextContent(
		"v2 · Current · Edit 2",
	);
});

test("the tab bar's Make a copy… on an earlier version copies that version", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });

	// Act
	const dialog = await tabBarMakeACopy();

	// Assert
	expect(await dialog.findByLabelText("From version")).toHaveTextContent(
		"v1 · Edit 1",
	);
});

const FILE_FORMATS: NetworkFileFormat[] = [
	{
		format: "pypsa-netcdf",
		framework: "PyPSA",
		title: "PyPSA NetCDF",
		file_extension: ".nc",
		can_import: true,
		can_export: true,
	},
	{
		format: "pypsa-csv",
		framework: "PyPSA",
		title: "PyPSA CSV",
		file_extension: ".zip",
		can_import: true,
		can_export: false,
	},
	{
		format: "calliope-netcdf",
		framework: "Calliope",
		title: "Calliope NetCDF",
		file_extension: ".nc",
		can_import: true,
		can_export: true,
	},
];

function exportsFiles(formats = FILE_FORMATS) {
	server.use(
		getGetCapabilitiesMockHandler({
			...capabilities(),
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats,
			},
		}),
	);
}

function exportSucceeds() {
	const sent: URLSearchParams[] = [];
	const accepted = {
		id: "exp-1",
		status: "queued",
		project: "gb",
		name: "zonal",
		version_id: "v2",
		framework: "PyPSA",
		format: "pypsa-netcdf",
		file_name: "zonal.nc",
		has_file: false,
		submitted_at: new Date().toISOString(),
		started_at: null,
		finished_at: null,
		error: null,
		failure_reason: null,
		problems: [],
	} satisfies NetworkExport;
	server.use(
		getExportNetworkMockHandler(({ request }) => {
			sent.push(new URL(request.url).searchParams);
			return accepted;
		}),
		getGetExportMockHandler(accepted),
	);
	return sent;
}

async function openNetworkMenu() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Network menu" }),
	);
	return within(await screen.findByRole("menu"));
}

test("the tab bar's menu on an earlier version offers Make a copy… and the export only", async () => {
	// Arrange
	exportsFiles();
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });

	// Act
	const menu = await openNetworkMenu();

	// Assert
	await waitFor(() =>
		expect(
			menu.getAllByRole("menuitem").map((item) => item.textContent),
		).toEqual(["Make a copy…", "Export as PyPSA NetCDF"]),
	);
});

test("the ⋯ menu offers an export for each format the network's framework can export, without its extension", async () => {
	// Arrange
	exportsFiles();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	const menu = await openNetworkMenu();

	// Assert
	const item = await menu.findByRole("menuitem", {
		name: /^Export as PyPSA NetCDF/,
	});
	expect(item).toHaveTextContent(/^Export as PyPSA NetCDF$/);
	expect(menu.queryByRole("menuitem", { name: /PyPSA CSV/ })).toBeNull();
	expect(menu.queryByRole("menuitem", { name: /Calliope/ })).toBeNull();
});

test("the ⋯ menu offers no export when the framework has no format to export to", async () => {
	// Arrange
	exportsFiles(FILE_FORMATS.filter((format) => format.framework !== "PyPSA"));
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	const menu = await openNetworkMenu();

	// Assert
	await menu.findByRole("menuitem", { name: "Make a copy…" });
	expect(menu.queryByRole("menuitem", { name: /Export/ })).toBeNull();
});

function menuLayout(menu: HTMLElement) {
	return [
		...menu.querySelectorAll('[role="menuitem"], [role="separator"]'),
	].map((node) =>
		node.getAttribute("role") === "separator" ? "—" : node.textContent,
	);
}

test("with nothing to export, the ⋯ menu draws no empty group", async () => {
	// Arrange
	exportsFiles([]);
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });

	// Act
	await openNetworkMenu();

	// Assert
	const menu = await screen.findByRole("menu");
	await waitFor(() => expect(menuLayout(menu)).toEqual(["Make a copy…"]));
});

test("with formats to export, the export starts its own group after Make a copy…", async () => {
	// Arrange
	exportsFiles();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	const items = await openNetworkMenu();
	await items.findByRole("menuitem", { name: /^Export as/ });

	// Assert
	expect(menuLayout(screen.getByRole("menu")).slice(0, 4)).toEqual([
		"Rename…",
		"Make a copy…",
		"—",
		"Export as PyPSA NetCDF",
	]);
});

test("the ⋯ menu's export is disabled with a spinner while the formats are read", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(async () => {
			await delay("infinite");
			return capabilities();
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	const menu = await openNetworkMenu();

	// Assert
	const item = await menu.findByRole("menuitem", { name: "Export" });
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(item.querySelector(".animate-spin")).not.toBeNull();
});

test("the ⋯ menu's export is disabled and Unavailable when the formats could not be read", async () => {
	// Arrange
	server.use(
		http.get("*/capabilities", () =>
			problem(500, "/problems/internal", "Broken."),
		),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	const menu = await openNetworkMenu();

	// Assert
	const item = await menu.findByRole("menuitem", { name: /^Export/ });
	await waitFor(() => expect(item).toHaveTextContent("ExportUnavailable"));
	expect(item).toHaveAttribute("aria-disabled", "true");
});

test("Export as… exports the current version in that format and follows it in the Activity tray", async () => {
	// Arrange
	exportsFiles();
	const sent = exportSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openNetworkMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: /^Export as PyPSA NetCDF/ }),
	);

	// Assert
	expect(
		await screen.findByRole("button", { name: "Activity: 1 running" }),
	).toBeVisible();
	expect(sent.map((params) => Object.fromEntries(params))).toEqual([
		{ format: "pypsa-netcdf" },
	]);
});

describe("with downloads captured", () => {
	const downloads = captureDownloads();

	test("an export started from the ⋯ menu saves its file once it succeeds, and toasts", async () => {
		// Arrange
		exportsFiles();
		exportSucceeds();
		server.use(
			getGetExportMockHandler({
				id: "exp-1",
				status: "succeeded",
				project: "gb",
				name: "zonal",
				version_id: "v2",
				framework: "PyPSA",
				format: "pypsa-netcdf",
				file_name: "zonal.nc",
				has_file: true,
				submitted_at: new Date().toISOString(),
				started_at: new Date().toISOString(),
				finished_at: new Date().toISOString(),
				error: null,
				failure_reason: null,
				problems: [],
			}),
		);
		await renderWithRouter({ initialLocation: NETWORK });
		const menu = await openNetworkMenu();

		// Act
		await userEvent.click(
			await menu.findByRole("menuitem", { name: /^Export as PyPSA NetCDF/ }),
		);

		// Assert
		expect(await screen.findByText("Exported zonal.nc")).toBeVisible();
		expect(downloads.map(({ url, fileName }) => ({ url, fileName }))).toEqual([
			{ url: "/api/exports/exp-1/file", fileName: "zonal.nc" },
		]);
	});
});

test("Export as… on an earlier version exports that version", async () => {
	// Arrange
	exportsFiles();
	const sent = exportSucceeds();
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1` });
	const menu = await openNetworkMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: /^Export as PyPSA NetCDF/ }),
	);

	// Assert
	await waitFor(() =>
		expect(sent.map((params) => Object.fromEntries(params))).toEqual([
			{ format: "pypsa-netcdf", version: "v1" },
		]),
	);
});

test("a refused export toasts the server's detail", async () => {
	// Arrange
	exportsFiles();
	server.use(
		http.post("*/projects/:project/networks/:name\\:export", () =>
			problem(
				503,
				"/problems/storage-unavailable",
				"The server cannot write files right now.",
			),
		),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	const menu = await openNetworkMenu();

	// Act
	await userEvent.click(
		await menu.findByRole("menuitem", { name: /^Export as PyPSA NetCDF/ }),
	);

	// Assert
	expect(await screen.findByText("Could not export zonal")).toBeVisible();
	expect(
		screen.getByText("The server cannot write files right now."),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "Activity" })).toBeVisible();
});

const DRAFT = {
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

test("with draft changes, the export says Saved version and exports the saved version", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFT);
	exportsFiles();
	const sent = exportSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await act(async () => draftsSettled());
	const menu = await openNetworkMenu();
	const item = await menu.findByRole("menuitem", {
		name: /^Export as PyPSA NetCDF/,
	});

	// Act
	await waitFor(() =>
		expect(within(item).getByText("Saved version")).toBeVisible(),
	);
	expect(within(item).queryByText(".nc")).toBeNull();
	await userEvent.click(item);

	// Assert
	await waitFor(() =>
		expect(sent.map((params) => Object.fromEntries(params))).toEqual([
			{ format: "pypsa-netcdf" },
		]),
	);
});

test("renaming moves the network's draft to the new name, on the version it was drafted on", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFT);
	updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(
		await screen.findByRole("region", { name: "Draft behind" }),
	).toBeVisible();
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal-2030")),
	).toMatchObject({ baseVersion: "v2", entries: DRAFT.entries });
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal")),
	).toBeUndefined();
});

test("a draft already held under the new name is kept, the renamed network's draft stays where it was, and the person is told", async () => {
	// Arrange
	const theirs = { ...DRAFT, baseVersion: "v9" };
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFT);
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("gb", "zonal-2030"),
		theirs,
	);
	updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(
		await screen.findByText(
			"zonal-2030 already had a draft in this browser, so the draft made on zonal was not moved.",
		),
	).toBeVisible();
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal-2030")),
	).toMatchObject({ baseVersion: "v9" });
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal")),
	).toMatchObject({ baseVersion: "v2" });
});

test("a draft the browser will not move stays under the old name, the rename still lands, and the person is told where it is", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFT);
	let stop = () => {};
	server.use(
		getUpdateNetworkMockHandler(async ({ request }) => {
			stop = abortIndexedDbCommits();
			current = { ...current, ...(await request.json()), version_id: "v3" };
			return current;
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: /Draft · 1 change/ });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(
		await screen.findByText(
			"This browser would not move your draft to zonal-2030.",
		),
	).toBeVisible();
	expect(
		screen.getByText("It stays in this browser under the old name, zonal."),
	).toBeVisible();
	expect(await screen.findByText("Network renamed")).toBeVisible();
	expect(router.state.location.pathname).toBe(
		"/projects/gb/networks/zonal-2030",
	);
	stop();
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal")),
	).toMatchObject({ baseVersion: "v2", entries: DRAFT.entries });
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal-2030")),
	).toBeUndefined();
});

test("a stored draft this build cannot read stays under the old name, and the person is told where it is", async () => {
	// Arrange
	const unreadable = { baseVersion: "v2", entries: "from a later build" };
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("gb", "zonal"),
		unreadable,
	);
	updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(
		await screen.findByText(
			"This browser would not move your draft to zonal-2030.",
		),
	).toBeVisible();
	expect(await screen.findByText("Network renamed")).toBeVisible();
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal")),
	).toEqual(unreadable);
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal-2030")),
	).toBeUndefined();
});

test("a draft another tab discarded before the rename moves nothing to the new name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFT);
	updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: /Draft · 1 change/ });
	storeInIndexedDb(
		"conductor",
		DRAFT_STORE,
		draftKey("gb", "zonal"),
		undefined,
	);

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(await screen.findByText("Network renamed")).toBeVisible();
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal-2030")),
	).toBeUndefined();
	expect(screen.queryByRole("button", { name: /Draft ·/ })).toBeNull();
});

test("a first draft another tab stored after this tab read none moves with the rename", async () => {
	// Arrange
	updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: /open versions$/ });
	await act(async () => draftsSettled());
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), DRAFT);

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(await screen.findByText("Network renamed")).toBeVisible();
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal-2030")),
	).toMatchObject({ baseVersion: "v2", entries: DRAFT.entries });
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal")),
	).toBeUndefined();
});

test("a moved draft keeps its life under the new name, so a rename begun on it in another tab still lands", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		...DRAFT,
		stamp: "their-stamp",
		life: "their-life",
	});
	updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: /Draft · 1 change/ });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(await screen.findByText("Network renamed")).toBeVisible();
	await act(async () => draftsSettled());
	expect(draftLife("gb", "zonal-2030")).toBe("their-life");
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal-2030")),
	).toMatchObject({ life: "their-life" });
});

test("Delete sends networks_deleted with a count of one", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(getDeleteNetworkMockHandler(() => {}));
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await confirmDelete();

	// Assert
	await screen.findByText("Deleted zonal");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("networks_deleted", { count: 1 });
});

test("a delete that finds the network already gone says so and sends no networks_deleted", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.delete(`*${NETWORK}`, () =>
			problem(404, "/problems/network-not-found", "No such network."),
		),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await confirmDelete();

	// Assert
	await screen.findByText("Deleted zonal");
	expect(track).not.toHaveBeenCalled();
});

test("a refused Delete sends no networks_deleted", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.delete(`*${NETWORK}`, () =>
			problem(503, "/problems/storage-unavailable", "No storage."),
		),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await confirmDelete();

	// Assert
	await screen.findByText("Could not delete zonal");
	expect(track).not.toHaveBeenCalled();
});

test("renaming in place sends network_renamed", async () => {
	// Arrange
	const track = startUserpilot();
	updateSucceeds();
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(await screen.findByText("Network renamed")).toBeVisible();
	expect(track.mock.calls).toEqual([["network_renamed"]]);
});

test("a rename in place the server refuses sends no network_renamed", async () => {
	// Arrange
	const track = startUserpilot();
	updateRefused(409, "/problems/network-exists", "Taken.");
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await renameTo("zonal-2030");

	// Assert
	expect(await header().findByRole("alert")).toBeVisible();
	expect(track).not.toHaveBeenCalledWith("network_renamed");
});
