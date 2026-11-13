import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import type { ProjectUpdate } from "@tz-ps-composer/sdk/generated/model/projectUpdate";
import { getListAllNetworksMockHandler } from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getDeleteProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
	getUpdateProjectMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-composer/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const NAME = "GB zonal · 20-zone models";

function page<T>(items: T[]) {
	return { items, total: items.length, limit: items.length, offset: 0 };
}

let projects: Project[];

function holding(count: number) {
	projects = [
		getGetProjectResponseMock({ name: NAME, network_count: count }),
		getGetProjectResponseMock({ name: "other", network_count: 0 }),
	];
}

beforeEach(() => {
	holding(2);
	server.use(
		getListRunsMockHandler(page([])),
		getListProjectsMockHandler(() => page(projects)),
		getListAllNetworksMockHandler(page([])),
	);
});

async function openItem(item: string) {
	const rendered = await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", { name: `Actions for ${NAME}` }),
	);
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
	return rendered;
}

test("deleting a project that holds networks needs its exact name typed, and takes them with it", async () => {
	// Arrange
	let cascade: string | null | undefined;
	server.use(
		getDeleteProjectMockHandler(({ request }) => {
			cascade = new URL(request.url).searchParams.get("cascade");
			projects = projects.slice(1);
		}),
	);
	const { router } = await openItem("Delete project…");
	const dialog = within(
		await screen.findByRole("dialog", { name: `Delete ${NAME}?` }),
	);
	expect(
		dialog.getByText(
			`This deletes ${NAME} and its 2 networks, with all their versions. It cannot be undone.`,
		),
	).toBeVisible();
	const typed = dialog.getByLabelText(`Type ${NAME} to confirm`);
	const confirm = dialog.getByRole("button", { name: "Delete" });
	expect(confirm).toBeDisabled();
	await userEvent.type(typed, "GB zonal{Enter}");
	expect(confirm).toBeDisabled();
	await userEvent.clear(typed);
	await userEvent.type(typed, ` ${NAME} {Enter}`);
	expect(confirm).toBeDisabled();
	expect(cascade).toBeUndefined();

	// Act
	await userEvent.clear(typed);
	await userEvent.type(typed, NAME);
	await userEvent.click(confirm);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("link", { name: new RegExp(`^${NAME}`) }),
		).toBeNull(),
	);
	expect(cascade).toBe("true");
	expect(screen.getByText(`Deleted ${NAME}`)).toBeVisible();
	expect(router.history.location.pathname).toBe("/");
});

test("a cascade that fails part-way reads Home again and shows the refusal", async () => {
	// Arrange
	let projectReads = 0;
	server.use(
		getListProjectsMockHandler(() => {
			projectReads += 1;
			return page(projects);
		}),
		http.delete("*/projects/*", () =>
			HttpResponse.json(
				{ status: 500, detail: "One network could not be removed." },
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	await openItem("Delete project…");
	const dialog = within(
		await screen.findByRole("dialog", { name: `Delete ${NAME}?` }),
	);
	await userEvent.type(dialog.getByLabelText(`Type ${NAME} to confirm`), NAME);
	const readsBefore = projectReads;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"One network could not be removed.",
	);
	await waitFor(() => expect(projectReads).toBeGreaterThan(readsBefore));
});

test("deleting an empty project asks once, with no name to type and no cascade", async () => {
	// Arrange
	holding(0);
	let cascade: string | null | undefined;
	server.use(
		getDeleteProjectMockHandler(({ request }) => {
			cascade = new URL(request.url).searchParams.get("cascade");
			projects = projects.slice(1);
		}),
	);
	await openItem("Delete project…");
	const dialog = within(
		await screen.findByRole("dialog", { name: `Delete ${NAME}?` }),
	);
	expect(
		dialog.getByText(
			"This cannot be undone. The project and its description are removed.",
		),
	).toBeVisible();
	expect(dialog.queryByRole("textbox")).toBeNull();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() => expect(cascade).toBeNull());
	expect(await screen.findByText(`Deleted ${NAME}`)).toBeVisible();
});

test("renaming a project updates its card and says so", async () => {
	// Arrange
	let sent: { project: string; data: ProjectUpdate } | undefined;
	server.use(
		getUpdateProjectMockHandler(async ({ request, params }) => {
			sent = { project: params.project, data: await request.json() };
			const renamed = getGetProjectResponseMock({
				name: "GB zonal",
				network_count: 2,
			});
			projects = [renamed];
			return renamed;
		}),
	);
	await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename project" }),
	);
	const name = dialog.getByLabelText("Name");

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "GB zonal");
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));

	// Assert
	expect(
		await screen.findByRole("link", { name: /^GB zonal2 networks/ }),
	).toBeVisible();
	await waitFor(() =>
		expect(sent).toEqual({ project: NAME, data: { name: "GB zonal" } }),
	);
	expect(await screen.findByText("Renamed to GB zonal")).toBeVisible();
});

test("a project's menu is off while its rename is in flight", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getUpdateProjectMockHandler(async () => {
			await answered;
			const renamed = getGetProjectResponseMock({
				name: "GB zonal",
				network_count: 2,
			});
			projects = [renamed];
			return renamed;
		}),
	);
	await openItem("Rename…");
	const name = within(
		await screen.findByRole("dialog", { name: "Rename project" }),
	).getByLabelText("Name");
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "GB zonal{Enter}");

	// Assert
	const menu = await screen.findByRole("button", {
		name: "Actions for GB zonal",
	});
	expect(menu).toBeDisabled();
	expect(menu.closest("[inert]")).not.toBeNull();
	answer();
	await waitFor(() =>
		expect(
			screen.getByRole("button", { name: "Actions for GB zonal" }),
		).toBeEnabled(),
	);
	expect(
		screen
			.getByRole("button", { name: "Actions for GB zonal" })
			.closest("[inert]"),
	).toBeNull();
});

test("a refused rename puts the old name back and shows the server's refusal", async () => {
	// Arrange
	server.use(
		http.patch("*/projects/:project", () =>
			HttpResponse.json(
				{ status: 409, detail: "A project named other already exists." },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	await openItem("Rename…");
	const name = within(
		await screen.findByRole("dialog", { name: "Rename project" }),
	).getByLabelText("Name");
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "other{Enter}");

	// Assert
	expect(
		await screen.findByText("A project named other already exists."),
	).toBeVisible();
	expect(
		screen.getByRole("link", { name: new RegExp(`^${NAME}`) }),
	).toBeVisible();
});
