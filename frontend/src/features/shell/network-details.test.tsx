import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { beforeEach, expect, test } from "vitest";
import { overviewReads } from "@/test/overview-reads";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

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
		details.getByRole("link", { name: /^All components/ }),
	).toHaveAttribute("href", `${NETWORK}/versions/v1/components`);
});

test("a link in Network details opens its page and closes the details", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	const details = await openDetails();

	// Act
	await userEvent.click(
		await details.findByRole("link", { name: /^All components/ }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toMatch(
			/^\/projects\/gb\/networks\/zonal\/components/,
		),
	);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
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
