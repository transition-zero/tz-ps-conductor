import { getGetCapabilitiesMockHandler } from "@tz-ps-composer/sdk/generated/capabilities/capabilities.msw";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { storeDraft } from "#/test/draft";
import {
	capabilities,
	network,
	networkPage,
	project,
	projectPage,
	version,
} from "#/test/fixtures";
import { type ReservedListing, serveReservedListing } from "#/test/networks";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const SOURCE = "Iberia 2035";
const OTHER = "Java-Bali dispatch";

interface Warehouse {
	networks: Record<string, Network[]>;
	listingReads: Record<string, number>;
}

function warehouse(networks: Record<string, Network[]>): Warehouse {
	const state: Warehouse = { networks, listingReads: {} };
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project(SOURCE), project(OTHER)]),
		),
		getGetProjectMockHandler(({ params }) => project(String(params.project))),
		getListNetworksMockHandler(({ params }) => {
			const name = String(params.project);
			state.listingReads[name] = (state.listingReads[name] ?? 0) + 1;
			return networkPage(state.networks[name] ?? []);
		}),
		getGetNetworkMockHandler(({ params }) => {
			const held = Object.values(state.networks)
				.flat()
				.find(
					(item) =>
						item.project === String(params.project) &&
						item.name === String(params.name),
				);
			return held ?? network(String(params.project), String(params.name));
		}),
		getListNetworkVersionsMockHandler({
			items: [version(6, "Baseline"), version(7, "Battery cost -18%")],
		}),
	);
	return state;
}

function iberia(others: Network[] = [], loose: Network[] = []) {
	return warehouse({
		[SOURCE]: [
			network(SOURCE, "iberia-base", { version_id: "v-7" }),
			network(SOURCE, "iberia-base 2"),
		],
		[OTHER]: others,
		_unassigned: loose,
	});
}

const LOOSE = [network("_unassigned", "loose-network")];

function captureCopy(state: Warehouse) {
	const sent: { body?: unknown; params?: Record<string, unknown> } = {};
	server.use(
		getCopyNetworkMockHandler(async ({ request, params }) => {
			const body = (await request.json()) as {
				name: string;
				project: string;
			};
			sent.body = body;
			sent.params = { ...params };
			const created = network(body.project, body.name);
			state.networks[body.project] = [
				...(state.networks[body.project] ?? []),
				created,
			];
			return created;
		}),
	);
	return sent;
}

async function openSaveAs() {
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Network actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Save as new network…" }),
	);
	return screen.findByRole("dialog", { name: "Save as new network" });
}

async function chooseProject(dialog: HTMLElement, label: string) {
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await userEvent.click(await screen.findByRole("option", { name: label }));
}

async function typeName(dialog: HTMLElement, text: string) {
	const field = within(dialog).getByLabelText("Name");
	await userEvent.clear(field);
	await userEvent.type(field, text);
}

test("save as new network opens on the source's project with the next free variant of its name", async () => {
	// Arrange
	iberia();

	// Act
	const dialog = await openSaveAs();

	// Assert
	expect(within(dialog).getByLabelText("Project")).toHaveTextContent(SOURCE);
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base 3"),
	);
	expect(within(dialog).queryByLabelText("From version")).toBeNull();
	expect(dialog).not.toHaveTextContent("draft");
});

test("the project picker lists every project and can be searched", async () => {
	// Arrange
	iberia([], LOOSE);
	const dialog = await openSaveAs();
	await userEvent.click(within(dialog).getByLabelText("Project"));

	// Act
	await userEvent.type(
		await screen.findByRole("combobox", { name: "Filter projects" }),
		"java",
	);

	// Assert
	expect(screen.getByRole("option", { name: OTHER })).toBeInTheDocument();
	expect(
		screen.queryByRole("option", { name: /Iberia 2035/ }),
	).not.toBeInTheDocument();
	await userEvent.clear(
		screen.getByRole("combobox", { name: "Filter projects" }),
	);
	expect(
		screen.getAllByRole("option").map((option) => option.textContent),
	).toEqual(["Iberia 2035 (selected)", OTHER, "<No Project>", "New project"]);
});

test.each<{ when: string; reserved: ReservedListing }>([
	{ when: "while its listing loads", reserved: "loading" },
	{ when: "while it holds no network", reserved: "no network" },
	{ when: "when its listing fails", reserved: "failed" },
])("the project picker leaves out <No Project> $when", async ({ reserved }) => {
	// Arrange
	iberia();
	serveReservedListing(reserved);
	const dialog = await openSaveAs();

	// Act
	await userEvent.click(within(dialog).getByLabelText("Project"));

	// Assert
	await screen.findByRole("option", { name: OTHER });
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(
		screen.getAllByRole("option").map((option) => option.textContent),
	).toEqual(["Iberia 2035 (selected)", OTHER, "New project"]);
});

test("from a network in <No Project>, the project picker lists it while its listing loads", async () => {
	// Arrange
	warehouse({ _unassigned: [network("_unassigned", "loose-network")] });
	serveReservedListing("loading");
	await renderWithRouter({
		initialLocation: "/projects/_unassigned/networks/loose-network",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Network actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Save as new network…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Save as new network",
	});

	// Act
	await userEvent.click(within(dialog).getByLabelText("Project"));

	// Assert
	await screen.findByRole("option", { name: OTHER });
	expect(
		screen.getAllByRole("option").map((option) => option.textContent),
	).toEqual([SOURCE, OTHER, "<No Project> (selected)", "New project"]);
});

test("switching project suggests the next free variant among that project's networks", async () => {
	// Arrange
	iberia([network(OTHER, "IBERIA-BASE")]);
	const dialog = await openSaveAs();
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base 3"),
	);

	// Act
	await chooseProject(dialog, OTHER);

	// Assert
	expect(within(dialog).getByLabelText("Project")).toHaveTextContent(OTHER);
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base 2"),
	);
});

test("a name free in the source's project but taken in the chosen one is refused before it is sent", async () => {
	// Arrange
	const state = iberia([network(OTHER, "scenario a")]);
	const sent = captureCopy(state);
	const dialog = await openSaveAs();
	await typeName(dialog, "Scenario A");

	// Act
	await chooseProject(dialog, OTHER);

	// Assert
	expect(within(dialog).getByLabelText("Name")).toHaveValue("Scenario A");
	expect(
		await within(dialog).findByText(
			"A network named scenario a already exists.",
		),
	).toBeInTheDocument();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await within(dialog).findByText(
			"A network named scenario a already exists.",
		),
	).toBeInTheDocument();
	expect(sent.body).toBeUndefined();
});

test("saving to another project copies the network there, announces it, refreshes both projects and opens it", async () => {
	// Arrange
	const state = iberia([network(OTHER, "java-base")]);
	const sent = captureCopy(state);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Network actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Save as new network…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Save as new network",
	});
	await chooseProject(dialog, OTHER);
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base"),
	);
	await userEvent.type(
		within(dialog).getByLabelText("Description"),
		"Branch for high VRE",
	);
	const sourceReadsBefore = state.listingReads[SOURCE] ?? 0;

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Created iberia-base in Java-Bali dispatch."),
	).toBeInTheDocument();
	expect(sent.params).toMatchObject({ project: SOURCE, name: "iberia-base" });
	expect(sent.body).toEqual({
		name: "iberia-base",
		project: OTHER,
		description: "Branch for high VRE",
	});
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Java-Bali dispatch/networks/iberia-base",
		),
	);
	expect(
		await screen.findByRole("heading", { name: "iberia-base" }),
	).toBeInTheDocument();
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
	const tree = within(screen.getByRole("navigation", { name: "Projects" }));
	await waitFor(() =>
		expect(
			tree
				.getAllByRole("link", { name: "iberia-base" })
				.map((link) => link.getAttribute("href")),
		).toContain("/projects/Java-Bali%20dispatch/networks/iberia-base"),
	);
	await waitFor(() =>
		expect(state.listingReads[SOURCE] ?? 0).toBeGreaterThan(sourceReadsBefore),
	);
});

test("a copy from the network sends no version and, with no description, no description", async () => {
	// Arrange
	const state = iberia();
	const sent = captureCopy(state);
	const dialog = await openSaveAs();
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base 3"),
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Created iberia-base 3 in Iberia 2035."),
	).toBeInTheDocument();
	expect(sent.body).toEqual({
		name: "iberia-base 3",
		project: SOURCE,
	});
});

test("saving into a New project creates the project, then the copy in it", async () => {
	// Arrange
	const state = iberia();
	const sent = captureCopy(state);
	const created: unknown[] = [];
	server.use(
		http.post("*/projects", async ({ request }) => {
			const body = (await request.json()) as { name: string };
			created.push(body);
			return HttpResponse.json(project(body.name), { status: 201 });
		}),
	);
	const dialog = await openSaveAs();
	await userEvent.click(within(dialog).getByLabelText("Project"));
	await userEvent.click(
		await screen.findByRole("option", { name: "New project" }),
	);
	const projectName = await within(dialog).findByLabelText("Project name");
	await userEvent.clear(projectName);
	await userEvent.type(projectName, "Fresh");
	await typeName(dialog, "copy a");

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Created copy a in Fresh."),
	).toBeInTheDocument();
	expect(created).toEqual([{ name: "Fresh" }]);
	expect(sent.body).toEqual({ name: "copy a", project: "Fresh" });
});

test("<No Project> can be chosen and is sent as the reserved project", async () => {
	// Arrange
	const state = iberia([], LOOSE);
	const sent = captureCopy(state);
	const dialog = await openSaveAs();

	// Act
	await chooseProject(dialog, "<No Project>");
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base"),
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Created iberia-base in <No Project>."),
	).toBeInTheDocument();
	expect(sent.body).toMatchObject({ project: "_unassigned" });
});

test.each([
	{
		status: 409,
		answer: () =>
			problemResponse(
				409,
				"network-exists",
				"A network named iberia-base 3 already exists.",
			),
		message: "A network named iberia-base 3 already exists.",
	},
	{
		status: 422,
		answer: () =>
			problemResponse(422, "validation-error", "The request is invalid.", {
				errors: [{ location: "body.name", message: "Too long" }],
			}),
		message: "Too long",
	},
])(
	"a $status refusal is shown on the name field",
	async ({ answer, message }) => {
		// Arrange
		iberia();
		server.use(
			http.post("*/projects/:project/networks/:name\\:copy", () => answer()),
		);
		const dialog = await openSaveAs();
		await waitFor(() =>
			expect(within(dialog).getByLabelText("Name")).toHaveValue(
				"iberia-base 3",
			),
		);

		// Act
		await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

		// Assert
		expect(await within(dialog).findByText(message)).toBeInTheDocument();
		expect(within(dialog).getByLabelText("Name")).toHaveAttribute(
			"aria-invalid",
			"true",
		);
	},
);

test("the project control is a combobox that reads out the chosen project", async () => {
	// Arrange
	iberia();

	// Act
	const dialog = await openSaveAs();

	// Assert
	expect(
		within(dialog).getByRole("combobox", { name: "Project" }),
	).toHaveTextContent(SOURCE);
});

test("a server refusal of the name clears when another project is chosen", async () => {
	// Arrange
	iberia();
	server.use(
		http.post("*/projects/:project/networks/:name\\:copy", () =>
			problemResponse(
				409,
				"network-exists",
				"A network named iberia-base 3 already exists.",
			),
		),
	);
	const dialog = await openSaveAs();
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base 3"),
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await within(dialog).findByText(
		"A network named iberia-base 3 already exists.",
	);

	// Act
	await chooseProject(dialog, OTHER);

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base"),
	);
	expect(
		within(dialog).queryByText("A network named iberia-base 3 already exists."),
	).not.toBeInTheDocument();
	expect(within(dialog).getByLabelText("Name")).not.toBeInvalid();
});

test("spaces around the name are warned about and trimmed before it is sent", async () => {
	// Arrange
	const state = iberia();
	const sent = captureCopy(state);
	const dialog = await openSaveAs();

	// Act
	await typeName(dialog, "  spaced  ");

	// Assert
	expect(
		within(dialog).getByText(
			"The spaces at the start and end will be removed.",
		),
	).toBeInTheDocument();

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Created spaced in Iberia 2035."),
	).toBeInTheDocument();
	expect(sent.body).toMatchObject({ name: "spaced" });
});

test("the dialog stays open until a copy in flight settles", async () => {
	// Arrange
	const state = iberia();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getCopyNetworkMockHandler(async () => {
			await held;
			const created = network(SOURCE, "iberia-base 3");
			state.networks[SOURCE]?.push(created);
			return created;
		}),
	);
	const dialog = await openSaveAs();
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("iberia-base 3"),
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await within(dialog).findByRole("button", { name: "Saving…" });

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	expect(screen.getByRole("dialog", { name: "Save as new network" })).toBe(
		dialog,
	);
	release();
	expect(
		await screen.findByRole("heading", { name: "iberia-base 3" }),
	).toBeInTheDocument();
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
});

test("the dialog says an open draft is not copied", async () => {
	// Arrange
	iberia();
	storeDraft(
		[
			{
				op: "create",
				type: "generators",
				name: "solar",
				body: { component_type: "Generator", name: "solar" },
			},
		],
		{ baseVersion: "v-7" },
	);

	// Act
	const dialog = await openSaveAs();

	// Assert
	expect(dialog).toHaveTextContent(
		"Your unsaved draft on iberia-base is not copied.",
	);
});

test("a copied network's page says where it was copied from, linking to the source", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network(OTHER, "iberia-base", { version_id: "c-2" }),
		),
		getListNetworkVersionsMockHandler({
			items: [
				version(1, "Copy of iberia-base v6", {
					version_id: "c-1",
					copied_from: {
						project: SOURCE,
						network: "iberia-base",
						version_id: "v-6",
					},
				}),
				version(2, "Edited", { version_id: "c-2" }),
			],
		}),
		getGetNetworkVersionMockHandler(({ params }) =>
			params.project === SOURCE &&
			params.name === "iberia-base" &&
			params.versionId === "v-6"
				? version(6, "Baseline")
				: version(99, "Wrong"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Java-Bali%20dispatch/networks/iberia-base",
	});

	// Assert
	const link = await screen.findByRole("link", {
		name: "Iberia 2035 / iberia-base v6",
	});
	expect(link).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base",
	);
	expect(link.parentElement).toHaveTextContent(
		"Copied from Iberia 2035 / iberia-base v6",
	);
});

test("on storage that keeps one version, a copied network names its source's current version", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(capabilities("one version")),
		getGetNetworkMockHandler(
			network(OTHER, "iberia-base", { version_id: "c-1" }),
		),
		getListNetworkVersionsMockHandler({
			items: [
				version(1, "", {
					version_id: "c-1",
					copied_from: {
						project: SOURCE,
						network: "iberia-base",
						version_id: "v-6",
					},
				}),
			],
		}),
		getGetNetworkVersionMockHandler(version(1, "", { version_id: "v-6" })),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Java-Bali%20dispatch/networks/iberia-base",
	});

	// Assert
	expect(
		await screen.findByRole("link", {
			name: "Iberia 2035 / iberia-base Current version",
		}),
	).toBeVisible();
	expect(screen.queryByRole("link", { name: /iberia-base v1$/ })).toBeNull();
});

test("a copy whose source version cannot be read names it by its short id", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(network(OTHER, "copy", { version_id: "c-1" })),
		getListNetworkVersionsMockHandler({
			items: [
				version(1, "Copy", {
					version_id: "c-1",
					copied_from: {
						project: "_unassigned",
						network: "gone",
						version_id: "0123456789abcdef",
					},
				}),
			],
		}),
		http.get("*/projects/:project/networks/:name/versions/:versionId", () =>
			problemResponse(404, "network-not-found", "no network 'gone'"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Java-Bali%20dispatch/networks/copy",
	});

	// Assert
	expect(
		await screen.findByRole("link", { name: "<No Project> / gone 01234567" }),
	).toHaveAttribute("href", "/projects/_unassigned/networks/gone");
});

test("a network that was not copied shows no lineage", async () => {
	// Arrange
	server.use(
		getGetNetworkMockHandler(
			network(SOURCE, "iberia-base", { version_id: "v-7" }),
		),
		getListNetworkVersionsMockHandler({
			items: [
				version(6, "Baseline", { copied_from: null }),
				version(7, "Battery cost -18%"),
			],
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(await screen.findByText("Battery cost -18%")).toBeInTheDocument();
	expect(screen.queryByText(/Copied from/)).not.toBeInTheDocument();
});

test("a source name holding brackets gets its next variant, and the copy path escapes it", async () => {
	// Arrange
	const state = warehouse({
		[SOURCE]: [network(SOURCE, "base (v2)", { version_id: "v-7" })],
	});
	let path = "";
	server.use(
		http.post("*/projects/:project/networks/:name\\:copy", ({ request }) => {
			path = new URL(request.url).pathname;
			const created = network(SOURCE, "base (v2) 2");
			state.networks[SOURCE]?.push(created);
			return HttpResponse.json(created, { status: 201 });
		}),
	);
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/base%20(v2)",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Network actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Save as new network…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Save as new network",
	});
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("base (v2) 2"),
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	await screen.findByText("Created base (v2) 2 in Iberia 2035.");
	expect(path).toBe("/api/projects/Iberia%202035/networks/base%20(v2):copy");
});

test.each([
	["Meta", "Name"],
	["Control", "Name"],
	["Meta", "Description"],
	["Control", "Description"],
])("%s+Enter in the %s field saves the copy", async (modifier, label) => {
	// Arrange
	const state = iberia();
	const sent = captureCopy(state);
	const dialog = await openSaveAs();
	await userEvent.click(within(dialog).getByLabelText(label));

	// Act
	await userEvent.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);

	// Assert
	expect(
		await screen.findByText(/^Created .* in Iberia 2035\.$/),
	).toBeInTheDocument();
	expect(sent.body).toMatchObject({ project: SOURCE });
});

test("Enter alone in the description adds a line and saves nothing", async () => {
	// Arrange
	const state = iberia();
	const sent = captureCopy(state);
	const dialog = await openSaveAs();
	const description = within(dialog).getByLabelText("Description");

	// Act
	await userEvent.type(description, "Branch{Enter}");

	// Assert
	expect(description).toHaveValue("Branch\n");
	expect(sent.body).toBeUndefined();
});
