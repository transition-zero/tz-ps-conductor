import type {
	ComponentBody,
	FieldDescription,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK } from "@/test/components";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 3,
	}),
];

const generator = (name: string) =>
	({ component_type: "Generator", name, bus: "Z1" }) as ComponentBody;

const LABELS = ["2019-01-07 00:00", "2019-01-07 01:00", "2019-01-07 02:00"];

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ["G1", "G2", "G3"].map(generator) },
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		timesteps: LABELS,
	});
	server.use(
		getGetNetworkSeriesMockHandler(({ request }): NetworkSeries => {
			const url = new URL(request.url);
			return {
				version_id: url.searchParams.get("version") ?? "v7",
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							url.searchParams
								.getAll("component")
								.map((name) => [name, [0.5, 0.5, 0.5]]),
						),
					},
				},
			};
		}),
	);
});

async function openPanel(base = NETWORK) {
	const user = userEvent.setup();
	const shown = await renderWithRouter({
		initialLocation: `${base}/components/generators`,
	});
	await user.click(
		within(
			await screen.findByTestId(gridTestId.cell("G2", "p_max_pu")),
		).getByRole("button", { name: /^Series · [\d,]+ steps$/ }),
	);
	const panel = await screen.findByRole("region", { name: "G2" });
	return { ...shown, user, panel };
}

test("Open in editor in the series panel opens the full page for the attribute, filtered to the component", async () => {
	// Arrange
	const { user, panel, router } = await openPanel();

	// Act
	await user.click(
		await within(panel).findByRole("link", { name: "Open in editor" }),
	);

	// Assert
	await screen.findByRole("grid", { name: "Values" });
	expect(router.history.location.pathname).toBe(
		`${NETWORK}/components/generators/series`,
	);
	expect(router.state.location.search).toMatchObject({
		attribute: "p_max_pu",
		name: "G2",
		component: "G2",
	});
	await waitFor(() =>
		expect(screen.getByRole("region", { name: "Values of G2" })).toBeVisible(),
	);
});

test("Open in editor on an earlier version opens that version's full page", async () => {
	// Arrange / Act
	const { panel } = await openPanel(`${NETWORK}/versions/v6`);

	// Assert
	const link = await within(panel).findByRole("link", {
		name: "Open in editor",
	});
	expect(link).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v6/components/generators/series?attribute=p_max_pu&name=G2&component=G2`,
	);
});

test("a column header's series badge opens the full page for that attribute", async () => {
	// Arrange
	const user = userEvent.setup();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Act
	await user.click(await screen.findByRole("link", { name: "2 series" }));

	// Assert
	await screen.findByRole("grid", { name: "Values" });
	expect(router.history.location.pathname).toBe(
		`${NETWORK}/components/generators/series`,
	);
	expect(router.state.location.search).toMatchObject({
		attribute: "p_max_pu",
	});
});

test("a column header's series badge on an earlier version links to that version's full page", async () => {
	// Arrange / Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v6/components/generators`,
	});

	// Assert
	expect(await screen.findByRole("link", { name: "2 series" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v6/components/generators/series?attribute=p_max_pu`,
	);
});

test("Open in editor for G1 shows G1 alone, among G10 to G19", async () => {
	// Arrange
	const names = ["G1", ...Array.from({ length: 10 }, (_, at) => `G1${at}`)];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: names.map(generator) },
		series: {
			generators: {
				p_max_pu: Object.fromEntries(names.map((name) => [name, 3])),
			},
		},
		timesteps: LABELS,
	});
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await user.click(
		within(
			await screen.findByTestId(gridTestId.cell("G1", "p_max_pu")),
		).getByRole("button", { name: /^Series · [\d,]+ steps$/ }),
	);
	const panel = await screen.findByRole("region", { name: "G1" });

	// Act
	await user.click(
		await within(panel).findByRole("link", { name: "Open in editor" }),
	);

	// Assert
	expect(
		await screen.findByRole("region", { name: "Values of G1" }),
	).toBeVisible();
});

test("a Ctrl-click on a column's series badge does not sort the column", async () => {
	// Arrange
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	const badge = await screen.findByRole("link", { name: "2 series" });

	// Act
	await user.keyboard("{Control>}");
	await user.click(badge);
	await user.keyboard("{/Control}");

	await act(async () => {});

	// Assert
	expect(
		screen.getByRole("columnheader", { name: /p_max_pu/ }),
	).toHaveAttribute("aria-sort", "none");
});

test("a page opened for one component shows its name in the Name box", async () => {
	// Arrange / Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators/series?attribute=p_max_pu&component=G2`,
	});

	// Assert
	expect(
		await screen.findByRole("region", { name: "Values of G2" }),
	).toBeVisible();
	expect(screen.getByRole("searchbox", { name: "Name" })).toHaveValue("G2");
});

test("emptying the Name box drops the one-component filter", async () => {
	// Arrange
	const user = userEvent.setup();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators/series?attribute=p_max_pu&component=G2`,
	});
	const box = await screen.findByRole("searchbox", { name: "Name" });
	await waitFor(() => expect(box).toHaveValue("G2"));

	// Act
	await user.clear(box);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("component"),
	);
	expect(box).toHaveValue("");
});

test("Clear filters empties the Name box a one-component page filled", async () => {
	// Arrange
	const user = userEvent.setup();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators/series?attribute=p_max_pu&component=G2`,
	});
	const box = await screen.findByRole("searchbox", { name: "Name" });
	await waitFor(() => expect(box).toHaveValue("G2"));

	// Act
	await user.click(screen.getByRole("button", { name: "Clear filters" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("component"),
	);
	expect(box).toHaveValue("");
});
