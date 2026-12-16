import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { seedCachedNetwork } from "@/features/networks/utils";
import { overviewReads } from "@/test/overview-reads";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const NETWORK = "/projects/gb/networks/zonal";

let current: Network;
let earlier: Network;

function version(id: string, number: number) {
	return {
		version_id: id,
		version_number: number,
		title: `Edit ${number}`,
		created_at: "2026-11-01T00:00:00Z",
		copied_from: null,
	};
}

beforeEach(() => {
	overviewReads();
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v2",
		status: "not_run",
		results_run_id: null,
		updated_at: new Date(Date.now() - 5 * 60_000).toISOString(),
		timesteps: ["2019-01-01T00:00:00", "2019-01-01T01:00:00"],
		component_counts: { buses: 5, generators: 6 },
	});
	earlier = {
		...current,
		version_id: "v1",
		timesteps: ["2019-01-01T00:00:00"],
		component_counts: { buses: 3, generators: 4 },
	};
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			new URL(request.url).searchParams.get("version") === "v1"
				? earlier
				: current,
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			version(String(params.versionId), params.versionId === "v1" ? 1 : 2),
		),
		getListNetworkVersionsMockHandler(() => ({
			items: [version("v1", 1), version("v2", 2)],
		})),
		getListFrameworkComponentTypesMockHandler(() => ({
			items: ["buses", "generators"].map((token) => ({
				url_token: token,
				component_type: token,
				field_count: 1,
				display: {
					glyph: "generic",
					rank: 0,
					visibility: "always",
					section: { slug: "other", rank: 0 },
					parent: null,
				},
			})),
		})),
	);
});

async function openDetails() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Network details" }),
	);
	return within(await screen.findByRole("dialog", { name: "zonal" }));
}

test("Network details in the tab row lists the network's components, then only Snapshots, Last solve and Last updated", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Act
	const details = await openDetails();

	// Assert
	expect(details.getByText("Network details")).toBeVisible();
	const components = await details.findByRole("list", { name: "Components" });
	await waitFor(() =>
		expect(
			within(components)
				.getAllByRole("listitem")
				.map((item) => item.textContent),
		).toEqual(["Buses 5", "Generators 6", "All components 11"]),
	);
	const facts = within(details.getByRole("list", { name: "Facts" }));
	expect(facts.getByText("Snapshots").closest("li")).toHaveTextContent(
		"Snapshots 2 snapshots",
	);
	expect(facts.getByText("Last updated").closest("li")).toHaveTextContent(
		"Last updated 5m ago",
	);
	expect(
		facts
			.getAllByRole("listitem")
			.map((item) => item.firstElementChild?.children[1]?.textContent),
	).toEqual(["Snapshots", "Last solve", "Last updated"]);
});

test("Network details on an earlier version lists that version's facts", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v1/map` });

	// Act
	const details = await openDetails();

	// Assert
	const facts = within(await details.findByRole("list", { name: "Facts" }));
	expect(facts.getByText("Snapshots").closest("li")).toHaveTextContent(
		"Snapshots 1 snapshot",
	);
	expect(
		within(details.getByRole("list", { name: "Components" }))
			.getByText("Buses")
			.closest("li"),
	).toHaveTextContent("Buses 3");
});

test("nothing in Network details is a link or opens an editor", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Act
	const details = await openDetails();

	// Assert
	const facts = within(await details.findByRole("list", { name: "Facts" }));
	await details.findByText("All components");
	expect(details.queryAllByRole("link")).toEqual([]);
	expect(facts.queryAllByRole("button")).toEqual([]);
});

test("Network details shows Try again when it cannot read a network seeded by its create", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	server.use(
		http.get("*/api/projects/gb/networks/zonal", () =>
			HttpResponse.json({ title: "Boom" }, { status: 500 }),
		),
	);
	seedCachedNetwork(queryClient, current);

	// Act
	const details = await openDetails();

	// Assert
	expect(
		await details.findByRole("button", { name: "Try again" }),
	).toBeVisible();
	expect(details.queryByRole("list", { name: "Facts" })).toBeNull();
});

test("the tab row puts the network menu after Solve", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	const solve = await screen.findByRole("button", { name: "Solve" });
	const menu = screen.getByRole("button", { name: "Network menu" });
	expect(
		solve.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
});

test("opening Network details sends preview_opened from its button", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Act
	await openDetails();

	// Assert
	expect(track.mock.calls).toEqual([
		["preview_opened", { what: "network_details", from: "button" }],
	]);
});

test("a read that fails with a problem sends error_shown with its slug", async () => {
	// Arrange
	const track = startUserpilot();
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	server.use(
		http.get("*/api/projects/gb/networks/zonal", () =>
			HttpResponse.json(
				{ type: "/problems/storage-unavailable", title: "Boom" },
				{ status: 503 },
			),
		),
	);
	seedCachedNetwork(queryClient, current);

	// Act
	const details = await openDetails();

	// Assert
	await details.findByRole("button", { name: "Try again" });
	await waitFor(() =>
		expect(track.mock.calls).toEqual([
			["preview_opened", { what: "network_details", from: "button" }],
			["error_shown", { type: "storage-unavailable" }],
		]),
	);
});
