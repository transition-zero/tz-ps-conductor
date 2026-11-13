import type { NetworkCopy } from "@tz-ps-composer/sdk/generated/model/networkCopy";
import type { NetworkSummary } from "@tz-ps-composer/sdk/generated/model/networkSummary";
import type { ProjectCreate } from "@tz-ps-composer/sdk/generated/model/projectCreate";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionResponseMock,
	getListAllNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getCreateProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-composer/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

function page<T>(items: T[]) {
	return { items, total: items.length, limit: items.length, offset: 0 };
}

function network(project: string): NetworkSummary {
	return {
		project,
		name: "base",
		framework: "PyPSA",
		created_at: "2026-11-01T00:00:00Z",
		updated_at: "2026-11-01T00:00:00Z",
		version_id: "id2",
		status: "not_run",
		unfinished_run_status: null,
		component_counts: {},
		snapshot_count: 24,
	};
}

const project = (name: string, daysAgo: number) =>
	getGetProjectResponseMock({
		name,
		network_count: 1,
		last_updated_at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
	});

let sent: { from: string; data: NetworkCopy } | undefined;
let created: ProjectCreate[];

function home(source: string, projects: string[]) {
	server.use(
		getListProjectsMockHandler(
			page(projects.map((name, index) => project(name, index))),
		),
		getListAllNetworksMockHandler(page([network(source)])),
	);
}

beforeEach(() => {
	sent = undefined;
	created = [];
	home("gb", ["gb", "vn", "_unassigned"]);
	server.use(
		getListRunsMockHandler(page([])),
		getListNetworkVersionsMockHandler({
			items: [
				getGetNetworkVersionResponseMock({
					version_id: "id2",
					version_number: 2,
					title: "Cheaper gas",
				}),
				getGetNetworkVersionResponseMock({
					version_id: "id1",
					version_number: 1,
					title: "Initial version",
				}),
			],
		}),
		getCopyNetworkMockHandler(async ({ request, params }) => {
			const data = await request.json();
			sent = { from: `${params.project}/${params.name}`, data };
			return getGetNetworkResponseMock({
				project: data.project,
				name: data.name,
			});
		}),
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
				framework: "PyPSA",
			}),
		),
		getCreateProjectMockHandler(async ({ request }) => {
			const data = await request.json();
			created.push(data);
			return getGetProjectResponseMock({ name: data.name });
		}),
	);
});

async function openFromRow() {
	const rendered = await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", { name: "Actions for base" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Make a copy…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	await dialog.findByLabelText("Name");
	return { ...rendered, dialog };
}

test("a copy from a row proposes its project and name, and is made at the chosen version and opened", async () => {
	// Arrange
	const { dialog, router } = await openFromRow();
	expect(dialog.getByLabelText("Project")).toHaveTextContent("gb");
	expect(dialog.getByLabelText("Name")).toHaveValue("base · copy");
	const version = dialog.getByLabelText("From version");
	expect(version).toHaveTextContent("v2 · Current · Cheaper gas");
	expect(version).toHaveAccessibleDescription(
		"Copies that version's inputs. Drafts, results and History stay with the original.",
	);
	await userEvent.click(version);
	await userEvent.click(
		await screen.findByRole("option", { name: "v1 · Initial version" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe(
			"/projects/gb/networks/base%20%C2%B7%20copy",
		),
	);
	expect(sent).toEqual({
		from: "gb/base",
		data: { project: "gb", name: "base · copy", version_id: "id1" },
	});
	expect(created).toEqual([]);
	expect(await screen.findByText("Copy saved")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Make a copy" })).toBeNull();
});

test("the project list leaves out Unassigned, and another project can be chosen", async () => {
	// Arrange
	const { dialog } = await openFromRow();
	await userEvent.click(dialog.getByLabelText("Project"));
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual(["gb", "vn"]);

	// Act
	await userEvent.click(screen.getByRole("option", { name: "vn" }));
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() => expect(sent?.data.project).toBe("vn"));
});

test("the store opens the same dialog from outside a row", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	act(() => useMakeCopy.getState().open({ project: "gb", name: "base" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	expect(await dialog.findByLabelText("Name")).toHaveValue("base · copy");
});

test("a copy of an Unassigned network with no other project proposes New Project 1 and creates it on submit", async () => {
	// Arrange
	home("_unassigned", ["_unassigned"]);
	const { dialog } = await openFromRow();
	expect(dialog.getByLabelText("Project")).toHaveTextContent("New Project 1");
	expect(created).toEqual([]);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() =>
		expect(sent).toEqual({
			from: "_unassigned/base",
			data: {
				project: "New Project 1",
				name: "base · copy",
				version_id: "id2",
			},
		}),
	);
	expect(created).toEqual([{ name: "New Project 1" }]);
});

test("a copy of an Unassigned network proposes the project updated last", async () => {
	// Arrange
	home("_unassigned", ["_unassigned", "vn", "gb"]);

	// Act
	const { dialog } = await openFromRow();

	// Assert
	expect(dialog.getByLabelText("Project")).toHaveTextContent("vn");
});

test("a taken name shows the server's refusal on the name field and keeps the dialog", async () => {
	// Arrange
	server.use(
		http.post("*/projects/gb/networks/base\\:copy", () =>
			HttpResponse.json(
				{ status: 409, detail: "gb already has a network named base · copy." },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	const { dialog } = await openFromRow();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"gb already has a network named base · copy.",
	);
	expect(dialog.getByLabelText("Name")).toBeInvalid();
});
