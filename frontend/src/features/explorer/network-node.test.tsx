import { getListComponentsMockHandler } from "@tz-ps-composer/sdk/generated/components/components.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-composer/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { expect, test, vi } from "vitest";
import { storeDraft } from "#/test/draft";
import { tree } from "#/test/explorer";
import {
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	network,
	networkPage,
	project,
	projectPage,
	run,
	runPage,
} from "#/test/fixtures";
import { holdIndexedDbReads } from "#/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const PYPSA_TYPES = componentTypeSummaryPage([
	componentTypeSummary("Bus", "buses"),
	componentTypeSummary("Carrier", "carriers"),
	componentTypeSummary("Generator", "generators"),
	componentTypeSummary("Line", "lines"),
	componentTypeSummary("Store", "stores"),
]);

const IBERIA = network("Iberia 2035", "iberia-base", {
	component_counts: { buses: 412, generators: 60, carriers: 9 },
});

function arrange({
	onTypes,
	shown = IBERIA,
}: {
	onTypes?: () => void;
	shown?: typeof IBERIA;
} = {}) {
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getListNetworksMockHandler(networkPage([shown])),
		getGetNetworkMockHandler(shown),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-1", series: {} }),
		getListFrameworkComponentTypesMockHandler(() => {
			onTypes?.();
			return PYPSA_TYPES;
		}),
		getGetFrameworkComponentTypeMockHandler(
			componentTypeDescription("Generator", "generators"),
		),
		getListComponentsMockHandler(componentPage([])),
	);
}

function typeLinks() {
	const types = tree().getByRole("list", { name: "iberia-base types" });
	return within(types)
		.getAllByRole("link")
		.map((link) => link.textContent);
}

test("on a type's route the network is open to its types, with counts and the empty ones folded", async () => {
	// Arrange
	arrange();

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators",
	});

	// Assert
	const generator = await tree().findByRole("link", { name: /^Generator/ });
	expect(generator).toHaveAttribute("aria-current", "page");
	expect(generator).toHaveTextContent("Generator60 components");
	expect(typeLinks()).toEqual([
		"Bus412 components",
		"Carrier9 components",
		"Generator60 components",
	]);
	expect(tree().getByRole("link", { name: "iberia-base" })).not.toHaveAttribute(
		"aria-current",
	);

	await userEvent.click(
		tree().getByRole("button", { name: "+ 2 empty types" }),
	);
	expect(typeLinks()).toEqual([
		"Bus412 components",
		"Carrier9 components",
		"Generator60 components",
		"Line0 components",
		"Store0 components",
	]);
});

test("the empty types listed fold away again, keeping the open one", async () => {
	// Arrange
	arrange();
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/stores",
	});
	await userEvent.click(
		await tree().findByRole("button", { name: "+ 1 empty type" }),
	);
	expect(typeLinks()).toContain("Line0 components");

	// Act
	await userEvent.click(
		tree().getByRole("button", { name: "- hide empty types" }),
	);

	// Assert
	expect(typeLinks()).toEqual([
		"Bus412 components",
		"Carrier9 components",
		"Generator60 components",
		"Store0 components",
	]);
	expect(
		tree().getByRole("button", { name: "+ 1 empty type" }),
	).toBeInTheDocument();
	expect(
		tree().queryByRole("button", { name: "- hide empty types" }),
	).not.toBeInTheDocument();
});

test("the empty types fold away again, keeping one the draft changes", async () => {
	// Arrange
	arrange();
	storeDraft(
		[
			{
				op: "update",
				type: "stores",
				name: "ES1-battery",
				patch: { e_nom: 1 },
				before: { e_nom: 0 },
			},
		],
		{ baseVersion: "iberia-base-v1" },
	);
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators",
	});
	await userEvent.click(
		await tree().findByRole("button", { name: "+ 1 empty type" }),
	);

	// Act
	await userEvent.click(
		tree().getByRole("button", { name: "- hide empty types" }),
	);

	// Assert
	expect(typeLinks()).toEqual([
		"Bus412 components",
		"Carrier9 components",
		"Generator60 components",
		"Store, unsaved changes0 components",
	]);
});

test("an empty network's types offer Add component, which asks for a type and opens its Add sheet", async () => {
	// Arrange
	arrange({ shown: network("Iberia 2035", "iberia-base") });
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
	});
	await userEvent.click(
		await tree().findByRole("button", { name: "Expand iberia-base" }),
	);
	const types = within(
		await tree().findByRole("list", { name: "iberia-base types" }),
	);
	expect(
		types.queryByRole("button", { name: /empty type/ }),
	).not.toBeInTheDocument();

	// Act
	await userEvent.click(
		await types.findByRole("button", { name: "Add component" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Generator" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Add generator" }),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(
		"/projects/Iberia 2035/networks/iberia-base/components/generators",
	);
});

test("the + beside the open network asks for a type and opens its Add sheet, without expanding the network", async () => {
	// Arrange
	arrange();
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Act
	await userEvent.click(
		await tree().findByRole("button", {
			name: "Add component to iberia-base",
		}),
	);
	const typesWhileChoosing = tree().queryByRole("list", {
		name: "iberia-base types",
	});
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Generator" }),
	);

	// Assert
	expect(typesWhileChoosing).not.toBeInTheDocument();
	expect(
		await screen.findByRole("dialog", { name: "Add generator" }),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(
		"/projects/Iberia 2035/networks/iberia-base/components/generators",
	);
});

test("a network you are not in has no + beside it", async () => {
	// Arrange
	arrange();

	// Act
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Assert
	await tree().findByRole("link", { name: "iberia-base" });
	expect(
		tree().queryByRole("button", { name: "Add component to iberia-base" }),
	).not.toBeInTheDocument();
});

test("a type in the tree links to its grid", async () => {
	// Arrange
	arrange();

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators",
	});

	// Assert
	expect(await tree().findByRole("link", { name: /^Bus/ })).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/components/buses",
	);
});

test("a collapsed network opens again when another of its types is opened", async () => {
	// Arrange
	arrange();
	const { router } = await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators",
	});
	await tree().findByRole("link", { name: /^Generator/ });
	await userEvent.click(
		tree().getByRole("button", { name: "Collapse iberia-base" }),
	);
	expect(
		tree().queryByRole("list", { name: "iberia-base types" }),
	).not.toBeInTheDocument();

	// Act
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name/components/$type",
			params: { project: "Iberia 2035", name: "iberia-base", type: "buses" },
		}),
	);

	// Assert
	expect(await tree().findByRole("link", { name: /^Bus/ })).toHaveAttribute(
		"aria-current",
		"page",
	);
});

test("an empty type that is open is not folded away", async () => {
	// Arrange
	arrange();

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/stores",
	});

	// Assert
	expect(await tree().findByRole("link", { name: /^Store/ })).toHaveAttribute(
		"aria-current",
		"page",
	);
	expect(
		tree().getByRole("button", { name: "+ 1 empty type" }),
	).toBeInTheDocument();
});

test("a network's types load only once it is expanded", async () => {
	// Arrange
	let requests = 0;
	arrange({
		onTypes: () => {
			requests += 1;
		},
	});
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	await tree().findByRole("link", { name: "iberia-base" });
	expect(requests).toBe(0);

	// Act
	await userEvent.click(
		tree().getByRole("button", { name: "Expand iberia-base" }),
	);

	// Assert
	expect(
		await tree().findByRole("link", { name: /^Generator/ }),
	).toBeInTheDocument();
	expect(requests).toBe(1);
});

function networkRow() {
	return tree()
		.getByRole("link", { name: /^iberia-base/ })
		.closest("li") as HTMLElement;
}

test("a network's row shows its component count and its status", async () => {
	// Arrange
	arrange({ shown: { ...IBERIA, status: "succeeded" } });

	// Act
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	await tree().findByRole("link", { name: /^iberia-base/ });

	// Assert
	const row = within(networkRow());
	expect(row.getByText("481")).toBeVisible();
	expect(row.getByRole("img", { name: "Status: succeeded" })).toBeVisible();
	expect(row.queryByRole("button", { name: "Run iberia-base" })).toBeNull();
});

test("a network that has not run has a play button, which asks before running", async () => {
	// Arrange
	arrange();
	const posted: string[] = [];
	server.use(
		http.post("*/projects/:project/networks/:name/runs", ({ params }) => {
			posted.push(String(params.name));
			return HttpResponse.json(run("r-1"), { status: 202 });
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(
		await tree().findByRole("button", { name: "Run iberia-base" }),
	);
	await userEvent.click(
		within(
			await screen.findByRole("alertdialog", { name: "Run iberia-base?" }),
		).getByRole("button", { name: "Run" }),
	);

	// Assert
	await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(posted).toEqual(["iberia-base"]);
});

test("the unsaved-changes dot follows the network's name", async () => {
	// Arrange
	arrange();
	storeDraft(
		[
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 1 },
				before: { p_nom: 3300 },
			},
		],
		{ baseVersion: "iberia-base-v1" },
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Assert
	expect(
		await tree().findByRole("link", {
			name: "iberia-base, unsaved changes",
		}),
	).toBeInTheDocument();
});

test("a network with unsaved changes asks to save them before running", async () => {
	// Arrange
	arrange();
	storeDraft(
		[
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 1 },
				before: { p_nom: 3300 },
			},
		],
		{ baseVersion: "iberia-base-v1" },
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	const play = await tree().findByRole("button", {
		name: "Save and run iberia-base",
	});
	await waitFor(() => expect(play).toBeEnabled());

	// Act
	await userEvent.click(play);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Save and run" }),
	).toBeVisible();
});

test("a network that has not run offers no run while its draft is still loading", async () => {
	// Arrange
	arrange();
	storeDraft(
		[
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 1 },
				before: { p_nom: 3300 },
			},
		],
		{ baseVersion: "iberia-base-v1" },
	);
	const release = holdIndexedDbReads();

	// Act
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	await tree().findByRole("link", { name: "iberia-base" });
	await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(
		tree().queryByRole("button", { name: "Run iberia-base" }),
	).not.toBeInTheDocument();
	release();
	expect(
		await tree().findByRole("button", { name: "Save and run iberia-base" }),
	).toBeVisible();
});

test("a solved network with unsaved changes offers Save and run in its row", async () => {
	// Arrange
	arrange({ shown: { ...IBERIA, status: "succeeded" } });
	storeDraft(
		[
			{
				op: "update",
				type: "generators",
				name: "ES1-ccgt",
				patch: { p_nom: 1 },
				before: { p_nom: 3300 },
			},
		],
		{ baseVersion: "iberia-base-v1" },
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Assert
	expect(
		await tree().findByRole("button", { name: "Save and run iberia-base" }),
	).toBeVisible();
	expect(
		within(networkRow()).queryByRole("img", { name: "Status: succeeded" }),
	).toBeNull();
});

test("a run started from the row reads queued until it starts running", async () => {
	// Arrange
	arrange();
	server.use(
		http.post("*/projects/:project/networks/:name/runs", () =>
			HttpResponse.json(run("r-1"), { status: 202 }),
		),
		http.get("*/runs", () => HttpResponse.json(runPage([run("r-1")]))),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(
		await tree().findByRole("button", { name: "Run iberia-base" }),
	);
	await userEvent.click(
		within(
			await screen.findByRole("alertdialog", { name: "Run iberia-base?" }),
		).getByRole("button", { name: "Run" }),
	);

	// Assert
	expect(
		await within(networkRow()).findByRole("img", { name: "Status: queued" }),
	).toBeVisible();
});

test("a run in flight in the row offers a stop button, which asks before cancelling, and the row offers Run again", async () => {
	// Arrange
	arrange();
	const running = run("r-1", { status: "running" });
	const posted: string[] = [];
	server.use(
		http.post("*/projects/:project/networks/:name/runs", () =>
			HttpResponse.json(run("r-1"), { status: 202 }),
		),
		http.get("*/runs", () =>
			HttpResponse.json(
				runPage([
					posted.length > 0 ? { ...running, status: "cancelled" } : running,
				]),
			),
		),
		http.post("*/runs/:id/cancel", ({ params }) => {
			posted.push(String(params.id));
			return HttpResponse.json(
				{ ...running, status: "cancelled" },
				{ status: 202 },
			);
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	await userEvent.click(
		await tree().findByRole("button", { name: "Run iberia-base" }),
	);
	await userEvent.click(
		within(
			await screen.findByRole("alertdialog", { name: "Run iberia-base?" }),
		).getByRole("button", { name: "Run" }),
	);

	// Act
	await userEvent.click(
		await within(networkRow()).findByRole("button", {
			name: "Cancel the run of iberia-base",
		}),
	);
	await userEvent.click(
		within(
			await screen.findByRole("alertdialog", { name: "Cancel this run?" }),
		).getByRole("button", { name: "Cancel run" }),
	);

	// Assert
	expect(
		await within(networkRow()).findByRole("button", {
			name: "Run iberia-base",
		}),
	).toBeInTheDocument();
	expect(posted).toEqual(["r-1"]);
});

test("a long network name stays on one line in the rail, with the whole name as its tooltip", async () => {
	// Arrange
	const long = network(
		"Iberia 2035",
		"minimum-capacity-factor-with-ramp-limits",
		{
			component_counts: { buses: 3 },
		},
	);
	arrange({ shown: long });

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	const link = await tree().findByRole("link", {
		name: "minimum-capacity-factor-with-ramp-limits",
	});
	expect(link).toHaveAttribute(
		"title",
		"minimum-capacity-factor-with-ramp-limits",
	);
	expect(
		within(link).getByText("minimum-capacity-factor-with-ramp-limits"),
	).toHaveClass("truncate");
});

test("the counts take the draft's creates and deletes in", async () => {
	// Arrange
	arrange();
	storeDraft(
		[
			{ op: "create", type: "generators", name: "new-1", body: {} },
			{ op: "create", type: "generators", name: "new-2", body: {} },
			{
				op: "delete",
				type: "buses",
				name: "ES1",
				cascade: false,
				referrers: [],
			},
		],
		{ baseVersion: "iberia-base-v1" },
	);

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators",
	});

	// Assert
	const row = within(
		(await tree().findByRole("link", { name: /^iberia-base/ })).closest(
			"li",
		) as HTMLElement,
	);
	expect(row.getByText("482")).toBeVisible();
	await tree().findByRole("link", { name: /^Generator/ });
	expect(typeLinks()).toEqual([
		"Bus, unsaved changes411 components",
		"Carrier9 components",
		"Generator, unsaved changes62 components",
	]);
});

test("the rail scrolls the current row into view when it becomes current, not when it re-renders", async () => {
	// Arrange
	arrange();
	const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
	try {
		const { router } = await renderWithRouter({
			initialLocation:
				"/projects/Iberia%202035/networks/iberia-base/components/generators",
		});
		await tree().findByRole("link", { name: /^Generator/ });
		const scrolledTo = () =>
			scroll.mock.contexts.map((row) => (row as Element).textContent);
		expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
		expect(scrolledTo()).toEqual(["Generator60 components"]);

		// Act
		await act(async () => {
			await router.invalidate();
		});

		// Assert
		expect(scrolledTo()).toEqual(["Generator60 components"]);

		// Act
		await userEvent.click(tree().getByRole("link", { name: /^Bus/ }));

		// Assert
		await waitFor(() =>
			expect(scrolledTo()).toEqual([
				"Generator60 components",
				"Bus412 components",
			]),
		);
	} finally {
		scroll.mockRestore();
	}
});
