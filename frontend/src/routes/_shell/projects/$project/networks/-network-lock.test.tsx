import { useGetNetwork } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { draftAccess } from "@/features/drafts/store";
import { failIndexedDbReads } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
} from "@/test/render";
import { server } from "@/test/server";

const seen = vi.hoisted(() => ({ access: [] as (string | undefined)[] }));

vi.mock("@/features/networks/network-overview", async () => {
	const { useEffect } = await import("react");
	const { draftAccess } = await import("@/features/drafts/store");
	return {
		NetworkOverview: ({ project, name }: { project: string; name: string }) => {
			useEffect(() => {
				seen.access.push(draftAccess(project, name));
			}, [project, name]);
			const { data } = useGetNetwork(project, name);
			return <p>{`The overview ${data?.version_id}`}</p>;
		},
	};
});

beforeEach(() => {
	seen.access = [];
	server.use(
		getGetNetworkMockHandler(
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				version_id: "v2",
			}),
		),
	);
});

test("a network's page mounts once its draft's lock is asked for", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/projects/gb/networks/zonal" });

	// Assert
	expect(await screen.findByText(/^The overview/)).toBeVisible();
	expect(seen.access[0]).toMatch(/^(pending|writer)$/);
});

test("a tab on an earlier version marks the network open, with no claim of its draft", async () => {
	// Act
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v1",
	});

	// Assert
	await waitFor(async () =>
		expect(
			((await navigator.locks.query()).held ?? []).some((each) =>
				each.name?.startsWith("conductor.present/gb/zonal/"),
			),
		).toBe(true),
	);
	expect(draftAccess("gb", "zonal")).toBeUndefined();
});

test("a save whose draft cannot be read offers Reload, which shows the new version", async () => {
	// Arrange
	const network = (version: number) =>
		getGetNetworkMockHandler(
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				version_id: `v${version}`,
			}),
		);
	server.use(network(2));
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal",
	});
	await screen.findByText("The overview v2");
	const stop = failIndexedDbReads();

	// Act
	server.use(network(3));
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage({ kind: "saved", key: "gb/zonal" });
	otherTab.close();

	// Assert
	const reload = await screen.findByRole("button", { name: "Reload" });
	expect(screen.getByText("The overview v2")).toBeVisible();
	stop();
	await userEvent.click(reload);
	expect(await screen.findByText("The overview v3")).toBeVisible();
});

test("a save announced while the network is read for its page shows the new version", async () => {
	// Arrange
	let reads = 0;
	let latest = 2;
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkMockHandler(async () => {
			reads += 1;
			const version = latest;
			if (reads === 1) await held;
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				version_id: `v${version}`,
			});
		}),
	);
	const rendered = renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal",
	});
	await waitFor(() => expect(reads).toBe(1));

	// Act
	latest = 3;
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage({ kind: "saved", key: "gb/zonal" });
	otherTab.close();
	release();
	await rendered;

	// Assert
	expect(await screen.findByText("The overview v3")).toBeVisible();
});

test("a tab back on a network, by way of another, at an earlier version claims no draft", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal",
	});
	await waitFor(() => expect(draftAccess("gb", "zonal")).toBe("writer"));
	await act(async () =>
		router.navigate({ href: "/projects/gb/networks/other/versions/v1" }),
	);
	await waitFor(() => expect(draftAccess("gb", "zonal")).toBeUndefined());

	// Act
	await act(async () =>
		router.navigate({ href: "/projects/gb/networks/zonal/versions/v1" }),
	);

	// Assert
	await waitFor(async () =>
		expect(
			((await navigator.locks.query()).held ?? []).some((each) =>
				each.name?.startsWith("conductor.present/gb/zonal/"),
			),
		).toBe(true),
	);
	expect(draftAccess("gb", "zonal")).toBeUndefined();
});

test("a tab that goes from an earlier version to a slow page claims no draft meanwhile", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	let asked = false;
	server.use(
		http.get("*/projects/gb/networks/other", async () => {
			asked = true;
			await answered;
			return HttpResponse.json(
				getGetNetworkResponseMock({ project: "gb", name: "other" }),
			);
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v1",
	});

	// Act
	void router.navigate({ href: "/projects/gb/networks/other" });
	await waitFor(() => expect(asked).toBe(true));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

	// Assert
	expect(draftAccess("gb", "zonal")).toBeUndefined();
	await act(async () => answer());
});

test("a later save whose draft can be read takes the Reload toast away", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects/gb/networks/zonal" });
	await screen.findByText("The overview v2");
	const otherTab = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => otherTab.close());
	const stop = failIndexedDbReads();
	otherTab.postMessage({ kind: "saved", key: "gb/zonal" });
	await screen.findByRole("button", { name: "Reload" });
	stop();

	// Act
	otherTab.postMessage({ kind: "saved", key: "gb/zonal" });

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("Could not read your draft.")).toBeNull(),
	);
});
