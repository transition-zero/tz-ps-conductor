import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { StoredWorkflowVersion } from "@tz-ps-conductor/sdk/generated/model/storedWorkflowVersion";
import {
	getGetWorkflowMockHandler,
	getListWorkflowVersionsMockHandler,
	getSaveWorkflowMockHandler,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { RAISE_GAS, storedWorkflow } from "@/test/workflows";

const HOUR = 60 * 60_000;

const versionOf = (
	number: number,
	hoursAgo: number,
	extra: Partial<StoredWorkflowVersion> = {},
): StoredWorkflow => {
	const stored = storedWorkflow("raise-gas", RAISE_GAS, number);
	return {
		...stored,
		version: {
			...stored.version,
			created_at: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
			...extra,
		},
	};
};

const V1 = versionOf(1, 72);
const V2 = versionOf(2, 30);
const V3 = versionOf(3, 5, { restored_from: V1.version.version_id });
const V4 = versionOf(4, 2);

const serve = (
	versions: StoredWorkflow[],
	current: StoredWorkflow = versions.at(-1) ?? V4,
) => {
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			if (asked === null) return current;
			const found = versions.find((each) => each.version.version_id === asked);
			if (found === undefined) throw new Error(`No version ${asked}`);
			return found;
		}),
		getListWorkflowVersionsMockHandler({
			items: versions.map((each) => each.version),
		}),
	);
};

const open = (search = "") =>
	renderWithRouter({
		initialLocation: `/projects/Demo/workflows/raise-gas${search}`,
	});

const gate = () => {
	let release = () => {};
	const waiting = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { waiting, release };
};

const badge = (name: RegExp | string) => screen.findByRole("button", { name });

// The editor's canvas takes the pointer press in jsdom, so the menus open from the keyboard.
const openMenu = async (trigger: HTMLElement) => {
	trigger.focus();
	await userEvent.keyboard("{Enter}");
	return screen.findByRole("menu");
};

const openList = async () => openMenu(await badge(/open versions/));

const rowTexts = (menu: HTMLElement) =>
	within(menu)
		.getAllByRole("menuitem")
		.map((row) => row.textContent);

beforeEach(() => {
	serve([V1, V2, V3, V4]);
});

test("opens the versions from the badge, newest first", async () => {
	// Arrange
	await open();

	// Act
	const menu = await openMenu(await badge("V4, open versions"));

	// Assert
	await within(menu).findByText("Latest");
	expect(rowTexts(menu)).toEqual([
		"v4Latest2h ago",
		"v3from v15h ago",
		"v21d ago",
		"v13d ago",
	]);
});

test("names a copy's source", async () => {
	// Arrange
	const copied = versionOf(1, 72, {
		copied_from: {
			project: "Demo",
			workflow: "base-gas",
			version_id: "base-gas-v3",
		},
	});
	serve([copied, V2]);
	await open();

	// Act
	const menu = await openList();

	// Assert
	expect(await within(menu).findByText("copy of base-gas")).toBeVisible();
});

test("finds a version", async () => {
	// Arrange
	await open();
	const menu = await openList();
	await within(menu).findByText("Latest");

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Find a version" }),
		"from",
	);

	// Assert
	await waitFor(() => expect(rowTexts(menu)).toEqual(["v3from v15h ago"]));
});

test("opens an old version from the list", async () => {
	// Arrange
	const { router } = await open();
	const menu = await openList();

	// Act
	await userEvent.click(await within(menu).findByText("v2"));

	// Assert
	expect(
		await screen.findByRole("status", { name: "Viewing version 2" }),
	).toBeVisible();
	expect(router.state.location.search).toMatchObject({
		version: V2.version.version_id,
	});
	const chip = await badge("V2, read-only, open versions");
	expect(chip.querySelector("svg.lucide-lock")).not.toBeNull();
	const reopened = await openMenu(chip);
	const row = within(reopened)
		.getAllByRole("menuitem")
		.find((each) => each.textContent?.startsWith("v2"));
	expect(row?.textContent).toContain("viewing");
});

test("keeps the tab and step when it opens a version", async () => {
	// Arrange
	const { router } = await open("?tab=step&step=solve");
	const menu = await openList();

	// Act
	await userEvent.click(await within(menu).findByText("v2"));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toMatchObject({
			version: V2.version.version_id,
			tab: "step",
			step: "solve",
		}),
	);
});

test("returns to editing from the latest row", async () => {
	// Arrange
	await open(`?version=${V2.version.version_id}`);
	await screen.findByRole("status", { name: "Viewing version 2" });
	const menu = await openList();

	// Act
	await userEvent.click(await within(menu).findByText("Latest"));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("status", { name: /Viewing/ })).toBeNull(),
	);
	expect(await badge("V4, open versions")).toBeVisible();
});

test("reads the workflow again when the versions show a newer one", async () => {
	// Arrange
	serve([V1, V2, V3], V3);
	await open();
	await badge("V3, open versions");
	serve([V1, V2, V3, V4]);

	// Act
	const menu = await openList();

	// Assert
	await waitFor(() =>
		expect(rowTexts(menu)).toEqual([
			"v4Latest2h ago",
			"v3from v15h ago",
			"v21d ago",
			"v13d ago",
		]),
	);
	expect(await badge("V4, open versions")).toBeVisible();
});

test("reads the workflow again past an older read under way when the versions show a newer one", async () => {
	// Arrange
	serve([V1, V2, V3], V3);
	const { queryClient } = await open();
	await badge("V3, open versions");
	const { waiting, release } = gate();
	onTestFinished(release);
	let reads = 0;
	server.use(
		getGetWorkflowMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== null)
				throw new Error("Not served");
			reads += 1;
			if (reads === 1) {
				await waiting;
				return V3;
			}
			return V4;
		}),
		getListWorkflowVersionsMockHandler({
			items: [V1, V2, V3, V4].map((each) => each.version),
		}),
	);
	void queryClient
		.fetchQuery({
			...storedWorkflowQueryOptions("Demo", "raise-gas"),
			staleTime: 0,
		})
		.catch(() => {});
	await waitFor(() => expect(reads).toBe(1));

	// Act
	const menu = await openList();

	// Assert
	await waitFor(() =>
		expect(rowTexts(menu)).toEqual([
			"v4Latest2h ago",
			"v3from v15h ago",
			"v21d ago",
			"v13d ago",
		]),
	);
	expect(await badge("V4, open versions")).toBeVisible();
	release();
	await waitFor(() => expect(reads).toBe(2));
	expect(await badge("V4, open versions")).toBeVisible();
});

test("reads the workflow again when a restore's answer cancels the read of a newer one", async () => {
	// Arrange
	serve([V1, V2, V3], V3);
	const { queryClient } = await open();
	await badge("V3, open versions");
	const { waiting, release } = gate();
	onTestFinished(release);
	let reads = 0;
	server.use(
		getGetWorkflowMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== null)
				throw new Error("Not served");
			reads += 1;
			if (reads === 1) await waiting;
			return V4;
		}),
		getListWorkflowVersionsMockHandler({
			items: [V1, V2, V3, V4].map((each) => each.version),
		}),
	);
	const menu = await openList();
	await waitFor(() => expect(reads).toBe(1));

	// Act
	await act(async () => {
		await queryClient.cancelQueries({
			queryKey: storedWorkflowQueryOptions("Demo", "raise-gas").queryKey,
			exact: true,
		});
	});
	release();

	// Assert
	expect(await badge("V4, open versions")).toBeVisible();
	const latest = await within(menu).findByRole("menuitem", {
		name: /^v4Latest/,
	});
	expect(latest).not.toHaveAttribute("aria-disabled");
});

test("keeps the newer version the versions read in over an older read begun before it lands", async () => {
	// Arrange
	serve([V1, V2, V3], V3);
	const { queryClient } = await open();
	await badge("V3, open versions");
	const first = gate();
	const second = gate();
	onTestFinished(first.release);
	onTestFinished(second.release);
	let reads = 0;
	server.use(
		getGetWorkflowMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== null)
				throw new Error("Not served");
			reads += 1;
			if (reads === 1) {
				await first.waiting;
				return V4;
			}
			await second.waiting;
			return V3;
		}),
		getListWorkflowVersionsMockHandler({
			items: [V1, V2, V3, V4].map((each) => each.version),
		}),
	);
	await openList();
	await waitFor(() => expect(reads).toBe(1));
	void queryClient
		.fetchQuery({
			...storedWorkflowQueryOptions("Demo", "raise-gas"),
			staleTime: 0,
		})
		.catch(() => {});
	await waitFor(() => expect(reads).toBe(2));
	first.release();
	expect(await badge("V4, open versions")).toBeVisible();

	// Act
	second.release();

	// Assert
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
	});
	expect(await badge("V4, open versions")).toBeVisible();
});

test("reads the versions again when the workflow read is newer than every one listed", async () => {
	// Arrange
	const V5 = versionOf(5, 1);
	serve([V1, V2, V3], V3);
	await open();
	await badge("V3, open versions");
	let lists = 0;
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== null)
				throw new Error("Not served");
			return V5;
		}),
		getListWorkflowVersionsMockHandler(() => {
			lists += 1;
			return {
				items: (lists === 1 ? [V1, V2, V3, V4] : [V1, V2, V3, V4, V5]).map(
					(each) => each.version,
				),
			};
		}),
	);

	// Act
	const menu = await openList();

	// Assert
	expect(await badge("V5, open versions")).toBeVisible();
	await waitFor(() =>
		expect(rowTexts(menu)).toEqual([
			"v5Latest1h ago",
			"v42h ago",
			"v3from v15h ago",
			"v21d ago",
			"v13d ago",
		]),
	);
});

test("keeps a newer version the versions read in over a save that answers after it", async () => {
	// Arrange
	const V5 = versionOf(5, 1);
	serve([V1, V2, V3], V3);
	await open();
	await badge("V3, open versions");
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit(
				"Demo",
				"raise-gas",
				"stored",
				(form) => ({ ...form, description: "Edited" }),
				{ base: { form: RAISE_GAS, baseVersionId: V3.version.version_id } },
			),
	);
	const { waiting, release } = gate();
	onTestFinished(release);
	server.use(
		getSaveWorkflowMockHandler(async () => {
			await waiting;
			return V4;
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await screen.findByRole("button", { name: "Saving…" });
	serve([V1, V2, V3, V4, V5]);
	await openList();
	await badge("V5, open versions");

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Saving…" })).toBeNull(),
	);
	expect(await badge("V5, open versions")).toBeVisible();
	expect(screen.queryByText("Saved")).toBeNull();
});

test("keeps a version written while the versions read the workflow again over that older read", async () => {
	// Arrange
	const V5 = versionOf(5, 1);
	serve([V1, V2, V3], V3);
	const { queryClient } = await open();
	await badge("V3, open versions");
	const { waiting, release } = gate();
	onTestFinished(release);
	let reads = 0;
	server.use(
		getGetWorkflowMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== null)
				throw new Error("Not served");
			reads += 1;
			await waiting;
			return V4;
		}),
		getListWorkflowVersionsMockHandler({
			items: [V1, V2, V3, V4, V5].map((each) => each.version),
		}),
	);
	await openList();
	await waitFor(() => expect(reads).toBe(1));
	act(() => {
		queryClient.setQueryData(
			storedWorkflowQueryOptions("Demo", "raise-gas").queryKey,
			V5,
		);
	});
	expect(await badge("V5, open versions")).toBeVisible();

	// Act
	release();

	// Assert
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
	});
	expect(await badge("V5, open versions")).toBeVisible();
});

test("reads the workflow again when its versions no longer hold the one read", async () => {
	// Arrange
	const REMADE = versionOf(1, 100, { version_id: "remade-v1" });
	serve([V1, V2, V3], V3);
	await open();
	await badge("V3, open versions");
	serve([REMADE]);

	// Act
	const menu = await openList();

	// Assert
	expect(await badge("V1, open versions")).toBeVisible();
	await waitFor(() => expect(rowTexts(menu)).toEqual(["v1Latest4d ago"]));
});

test("offers to try again when the versions no longer hold the workflow read and its newest cannot be read", async () => {
	// Arrange
	const REMADE = versionOf(1, 100, { version_id: "remade-v1" });
	serve([V1, V2, V3], V3);
	await open();
	await badge("V3, open versions");
	serve([REMADE]);
	let reads = 0;
	server.use(
		getGetWorkflowMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.get("version") !== null)
				throw new Error("Only the newest is read");
			reads += 1;
			if (reads === 1)
				throw HttpResponse.json(
					{ type: "about:blank", title: "Server error", status: 500 },
					{ status: 500 },
				);
			return REMADE;
		}),
	);

	// Act
	const menu = await openList();

	// Assert
	expect(
		await within(menu).findByText("Could not load the versions."),
	).toBeVisible();
	await userEvent.click(
		within(menu).getByRole("button", { name: "Try again" }),
	);
	await waitFor(() => expect(rowTexts(menu)).toEqual(["v1Latest4d ago"]));
});

test("reads the versions again when a save lands while they are first read", async () => {
	// Arrange
	serve([V1, V2, V3], V3);
	await open();
	await badge("V3, open versions");
	act(() =>
		useWorkflowDrafts
			.getState()
			.edit(
				"Demo",
				"raise-gas",
				"stored",
				(form) => ({ ...form, description: "Edited" }),
				{ base: { form: RAISE_GAS, baseVersionId: V3.version.version_id } },
			),
	);
	const save = gate();
	const list = gate();
	onTestFinished(save.release);
	onTestFinished(list.release);
	let lists = 0;
	server.use(
		getSaveWorkflowMockHandler(async () => {
			await save.waiting;
			return V4;
		}),
		getListWorkflowVersionsMockHandler(async () => {
			lists += 1;
			if (lists === 1) {
				await list.waiting;
				return { items: [V1, V2, V3].map((each) => each.version) };
			}
			return { items: [V1, V2, V3, V4].map((each) => each.version) };
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: /Save version/ }),
	);
	await screen.findByRole("button", { name: "Saving…" });
	const menu = await openList();
	await waitFor(() => expect(lists).toBe(1));
	save.release();
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Saving…" })).toBeNull(),
	);

	// Act
	list.release();

	// Assert
	await waitFor(() =>
		expect(rowTexts(menu)).toEqual([
			"v4Latest2h ago",
			"v3from v15h ago",
			"v21d ago",
			"v13d ago",
		]),
	);
});

test("offers no way back to the latest version the workflow read is still behind", async () => {
	// Arrange
	serve([V1, V2, V3], V3);
	await open();
	await badge("V3, open versions");
	server.use(
		getListWorkflowVersionsMockHandler({
			items: [V1, V2, V3, V4].map((each) => each.version),
		}),
	);

	// Act
	const menu = await openList();

	// Assert
	const latest = await within(menu).findByRole("menuitem", {
		name: /^v4Latest/,
	});
	expect(latest).toHaveAttribute("aria-disabled", "true");
	expect(latest).not.toHaveAttribute("href");
});

test("shows the versions loading, and failing with Try again", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	let reads = 0;
	server.use(
		getListWorkflowVersionsMockHandler(async () => {
			reads += 1;
			if (reads === 1) {
				await held;
				throw HttpResponse.json(
					{ type: "about:blank", title: "Server error", status: 500 },
					{ status: 500 },
				);
			}
			return { items: [V1, V2, V3, V4].map((each) => each.version) };
		}),
	);
	await open();

	// Act
	const menu = await openList();

	// Assert
	await waitFor(() =>
		expect(menu.querySelectorAll("[data-slot=skeleton]")).toHaveLength(2),
	);
	release();
	expect(
		await within(menu).findByText("Could not load the versions."),
	).toBeVisible();
	await userEvent.click(
		within(menu).getByRole("button", { name: "Try again" }),
	);
	expect(await within(menu).findByText("Latest")).toBeVisible();
});

test("draws no badge for a new workflow", async () => {
	// Arrange
	await useWorkflowDrafts.getState().create("Demo", "raise-gas", RAISE_GAS);

	// Act
	await open("?draft=true");

	// Assert
	await screen.findByRole("group", { name: "Inputs" });
	expect(screen.queryByRole("button", { name: /open versions/ })).toBeNull();
});
