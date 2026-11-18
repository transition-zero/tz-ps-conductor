import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getGetNetworkResponseMock,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getDeleteProjectMockHandler,
	getGetProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
	getUpdateProjectMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import axe from "axe-core";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const DAY = 86_400_000;
const empty = { items: [], total: 0, limit: 0, offset: 0 };

const problem = (status: number, detail: string) =>
	HttpResponse.json(
		{ status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);

const network = (
	name: string,
	daysAgo: number,
	overrides: Partial<Network> = {},
): Network =>
	getGetNetworkResponseMock({
		project: "Aurelia",
		name,
		updated_at: new Date(Date.now() - daysAgo * DAY).toISOString(),
		status: "succeeded",
		...overrides,
	});

let project: Project;
let networks: Network[];
let saved: unknown[];

beforeEach(() => {
	project = getGetProjectResponseMock({
		name: "Aurelia",
		description: "",
		created_at: "2026-10-08T09:00:00Z",
		last_updated_at: new Date(Date.now() - 3 * DAY).toISOString(),
	});
	networks = [network("A", 1)];
	saved = [];
	server.use(
		getGetProjectMockHandler(({ params }) => {
			if (params.project !== project.name)
				throw problem(404, "No such project.");
			return { ...project, network_count: networks.length };
		}),
		getUpdateProjectMockHandler(async ({ request }) => {
			const body = (await request.json()) as Partial<Project>;
			saved.push(body);
			project = { ...project, ...body };
			return project;
		}),
		getListNetworksMockHandler(() => ({
			...empty,
			items: networks,
			total: networks.length,
		})),
		getListProjectsMockHandler(() => ({ ...empty, items: [project] })),
		getListAllNetworksMockHandler(empty),
		getListRunsMockHandler(empty),
		getGetCapabilitiesMockHandler(),
	);
});

const info = () =>
	screen.getByRole("button", { name: "Project details", hidden: true });

async function openDetails() {
	const rendered = await renderWithRouter({
		initialLocation: "/projects/Aurelia",
	});
	await userEvent.click(
		await screen.findByRole("button", { name: "Project details" }),
	);
	const drawer = await screen.findByRole("dialog", { name: "Project details" });
	return { ...rendered, drawer, details: within(drawer) };
}

const fact = (drawer: HTMLElement, label: string) =>
	within(drawer).getByText(label).closest("div");

test("the details count every network and give the last-updated one's solve", async () => {
	// Arrange
	networks = [
		...Array.from({ length: 7 }, (_, i) => network(`N${i}`, i + 2)),
		network("Latest", 1, { status: "failed" }),
	];

	// Act
	const { drawer, details } = await openDetails();

	// Assert
	expect(info()).toHaveAttribute("aria-expanded", "true");
	expect(details.getByText("Aurelia")).not.toHaveRole("button");
	expect(fact(drawer, "Networks")).toHaveTextContent(/^Networks8$/);
	await waitFor(() =>
		expect(fact(drawer, "Last solve")).toHaveTextContent(
			/^Last solveFailed · 1d ago$/,
		),
	);
	expect(fact(drawer, "Last updated")).toHaveTextContent(
		/^Last updated3d ago$/,
	);
	expect(fact(drawer, "Created")).toHaveTextContent(/^Created8 Oct 2026$/);
});

test("a project whose networks never solved reads Not run", async () => {
	// Arrange
	networks = [network("A", 1, { status: "not_run" })];

	// Act
	const { drawer } = await openDetails();

	// Assert
	await waitFor(() =>
		expect(fact(drawer, "Last solve")).toHaveTextContent(/^Last solveNot run$/),
	);
});

test("Add a description takes two lines with Shift+Enter, and Enter saves both", async () => {
	// Arrange
	const { details } = await openDetails();

	// Act
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);
	await userEvent.keyboard("First line{Shift>}{Enter}{/Shift}Second line");
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(saved).toEqual([{ description: "First line\nSecond line" }]),
	);
	expect(
		await details.findByRole("button", {
			name: /First line\s+Second line/,
		}),
	).toBeVisible();
	expect(details.queryByRole("textbox", { name: "Description" })).toBeNull();
});

test("a refused description keeps the draft open with the problem's detail", async () => {
	// Arrange
	server.use(
		getUpdateProjectMockHandler(() => {
			throw problem(422, "The description is too long.");
		}),
	);
	const { details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);

	// Act
	await userEvent.keyboard("Too much{Enter}");

	// Assert
	const editor = await details.findByRole("textbox", { name: "Description" });
	expect(editor).toHaveValue("Too much");
	expect(editor).toHaveAccessibleDescription("The description is too long.");
});

test("Escape while describing restores the description and keeps the details open", async () => {
	// Arrange
	const { details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Add a description" }),
	);

	// Act
	await userEvent.keyboard("Draft{Escape}");

	// Assert
	expect(details.queryByRole("textbox", { name: "Description" })).toBeNull();
	expect(screen.getByRole("dialog", { name: "Project details" })).toBeVisible();
	expect(saved).toEqual([]);
});

test("Escape closes the details and gives focus back to the ⓘ, and axe finds nothing", async () => {
	// Arrange
	const { drawer } = await openDetails();
	const { violations } = await axe.run(drawer);
	expect(violations).toEqual([]);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Project details" }),
		).toBeNull(),
	);
	expect(info()).toHaveFocus();
	expect(info()).toHaveAttribute("aria-expanded", "false");
});

test("Rename… in the details closes them and opens the title's editor", async () => {
	// Arrange
	const { details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Actions for Aurelia" }),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Project details" }),
		).toBeNull(),
	);
	const input = screen.getByRole("textbox", { name: "Project name" });
	await waitFor(() => expect(input).toHaveFocus());
	expect(input).toHaveValue("Aurelia");
});

test("Delete project… in the details goes to the Projects overview", async () => {
	// Arrange
	server.use(getDeleteProjectMockHandler());
	const { router, details } = await openDetails();
	await userEvent.click(
		details.getByRole("button", { name: "Actions for Aurelia" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Delete project…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete Aurelia?" }),
	);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Type Aurelia to confirm" }),
		"Aurelia",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
});
