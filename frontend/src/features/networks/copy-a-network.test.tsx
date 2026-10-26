import { http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import type { Network } from "#/sdk/generated/model/network";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import { storeDraft } from "#/test/draft";
import {
	network,
	networkPage,
	project,
	projectPage,
	version,
} from "#/test/fixtures";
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

function arrange() {
	const networks: Record<string, Network[]> = {
		Sandbox: [],
		[SOURCE]: [
			network(SOURCE, "iberia-base", { version_id: "v-7" }),
			network(SOURCE, "iberia-highvre", { version_id: "v-7" }),
		],
		[OTHER]: [network(OTHER, "java-base")],
	};
	const sent: { params?: Record<string, unknown>; body?: unknown } = {};
	server.use(
		getListProjectsMockHandler(
			projectPage([
				project("_unassigned"),
				project("Sandbox"),
				project(SOURCE),
				project(OTHER),
			]),
		),
		getGetProjectMockHandler(({ params }) => project(String(params.project))),
		getListNetworksMockHandler(({ params }) =>
			networkPage(networks[String(params.project)] ?? []),
		),
		getGetNetworkMockHandler(({ params }) => {
			const held = Object.values(networks)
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
		getCopyNetworkMockHandler(async ({ request, params }) => {
			const body = (await request.json()) as { name: string; project: string };
			sent.body = body;
			sent.params = { ...params };
			const created = network(body.project, body.name);
			networks[body.project] = [...(networks[body.project] ?? []), created];
			return created;
		}),
	);
	return sent;
}

async function openCopyTab() {
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	await userEvent.click(
		await within(screen.getByRole("banner")).findByRole("button", {
			name: "New network",
		}),
	);
	const dialog = await screen.findByRole("dialog", { name: "New network" });
	await userEvent.click(
		within(dialog).getByRole("tab", { name: "Copy a network" }),
	);
	return dialog;
}

async function pick(dialog: HTMLElement, label: string, option: string) {
	await userEvent.click(within(dialog).getByLabelText(label));
	await userEvent.click(await screen.findByRole("option", { name: option }));
}

async function duplicateFrom(trigger: HTMLElement) {
	await userEvent.click(trigger);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Duplicate network…" }),
	);
	return screen.findByRole("dialog", { name: "New network" });
}

test("the Copy a network tab copies the chosen version into the chosen project and opens the copy", async () => {
	// Arrange
	const sent = arrange();
	const dialog = await openCopyTab();
	await pick(dialog, "From project", SOURCE);
	await pick(dialog, "From network", "iberia-base");
	await waitFor(() =>
		expect(within(dialog).getByLabelText("From version")).toHaveTextContent(
			"v7 Battery cost -18%",
		),
	);
	await pick(dialog, "From version", "v6 Baseline");
	await pick(dialog, "Project", OTHER);
	expect(within(dialog).getByLabelText("Name")).toHaveValue(
		"Copy of iberia-base",
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Copy network" }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Copy of iberia-base" }),
	).toBeInTheDocument();
	expect(sent.params).toMatchObject({ project: SOURCE, name: "iberia-base" });
	expect(sent.body).toEqual({
		name: "Copy of iberia-base",
		project: OTHER,
		version_id: "v-6",
	});
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("a name the server refuses on a copy is shown on the name field", async () => {
	// Arrange
	arrange();
	server.use(
		http.post("*/projects/:project/networks/:name\\:copy", () =>
			problemResponse(
				409,
				"network-exists",
				"A network named Copy of iberia-base already exists.",
			),
		),
	);
	const dialog = await openCopyTab();
	await pick(dialog, "From project", SOURCE);
	await pick(dialog, "From network", "iberia-base");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Copy network" }),
	);

	// Assert
	expect(
		await within(dialog).findByText(
			"A network named Copy of iberia-base already exists.",
		),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Name")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
});

test("a copy with no source network chosen is refused before it is sent", async () => {
	// Arrange
	const sent = arrange();
	const dialog = await openCopyTab();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Copy network" }),
	);

	// Assert
	expect(
		await within(dialog).findByText("Choose a network"),
	).toBeInTheDocument();
	expect(sent.body).toBeUndefined();
});

test("Duplicate on the tree row opens the Copy a network tab with the source filled in", async () => {
	// Arrange
	const sent = arrange();
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	const tree = within(
		await screen.findByRole("navigation", { name: "Projects" }),
	);

	// Act
	const dialog = await duplicateFrom(
		await tree.findByRole("button", { name: "iberia-highvre actions" }),
	);

	// Assert
	expect(
		within(dialog).getByRole("tab", { name: "Copy a network" }),
	).toHaveAttribute("aria-selected", "true");
	expect(within(dialog).getByLabelText("From project")).toHaveTextContent(
		SOURCE,
	);
	expect(within(dialog).getByLabelText("From network")).toHaveTextContent(
		"iberia-highvre",
	);
	expect(within(dialog).getByLabelText("Project")).toHaveTextContent(SOURCE);
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue(
			"Copy of iberia-highvre",
		),
	);
	await waitFor(() =>
		expect(within(dialog).getByLabelText("From version")).toHaveTextContent(
			"v7 Battery cost -18%",
		),
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Copy network" }),
	);

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Copy of iberia-highvre" }),
	).toBeInTheDocument();
	expect(sent.params).toMatchObject({
		project: SOURCE,
		name: "iberia-highvre",
	});
	expect(sent.body).toEqual({
		name: "Copy of iberia-highvre",
		project: SOURCE,
		version_id: "v-7",
	});
});

test("Duplicate in the network list opens the Copy a network tab with the source filled in", async () => {
	// Arrange
	arrange();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	const cell = within(
		await screen.findByTestId(gridTestId.cell("iberia-highvre", "actions")),
	);

	// Act
	const dialog = await duplicateFrom(
		cell.getByRole("button", { name: "iberia-highvre actions" }),
	);

	// Assert
	expect(
		within(dialog).getByRole("tab", { name: "Copy a network" }),
	).toHaveAttribute("aria-selected", "true");
	expect(within(dialog).getByLabelText("From network")).toHaveTextContent(
		"iberia-highvre",
	);
});

test("the Copy a network tab says an open draft on the source is not copied", async () => {
	// Arrange
	arrange();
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
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	const tree = within(
		await screen.findByRole("navigation", { name: "Projects" }),
	);

	// Act
	const dialog = await duplicateFrom(
		await tree.findByRole("button", { name: "iberia-base actions" }),
	);

	// Assert
	expect(dialog).toHaveTextContent(
		"Your unsaved draft on iberia-base is not copied.",
	);
});
