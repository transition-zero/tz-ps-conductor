import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import type { ProjectUpdate } from "@tz-ps-conductor/sdk/generated/model/projectUpdate";
import { getListAllNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getDeleteProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
	getUpdateProjectMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import {
	failIndexedDbKeyReads,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { holdElsewhere } from "@/test/web-locks";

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
	expect(await screen.findByText(`Deleted ${NAME}`)).toBeVisible();
	await waitFor(() =>
		expect(
			screen.queryByRole("link", { name: new RegExp(`^${NAME}`) }),
		).toBeNull(),
	);
	expect(cascade).toBe("true");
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

test("a rename while another tab has one of the project's networks open is not sent, and says so", async () => {
	// Arrange
	let sent = 0;
	server.use(
		getUpdateProjectMockHandler(() => {
			sent += 1;
			return getGetProjectResponseMock({ name: "GB zonal", network_count: 2 });
		}),
	);
	holdElsewhere(`conductor.draft/${NAME}/zonal`);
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
		await dialog.findByText(`Another tab has a network of ${NAME} open.`),
	).toBeVisible();
	expect(sent).toBe(0);
});

test("a rename while another tab has an earlier version of one of the project's networks open is not sent, and says so", async () => {
	// Arrange
	let sent = 0;
	server.use(
		getUpdateProjectMockHandler(() => {
			sent += 1;
			return getGetProjectResponseMock({ name: "GB zonal", network_count: 2 });
		}),
	);
	holdElsewhere(`conductor.present/${NAME}/zonal/elsewhere`);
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
		await dialog.findByText(`Another tab has a network of ${NAME} open.`),
	).toBeVisible();
	expect(sent).toBe(0);
});

test("a rename while the stored drafts cannot be read is not sent, and says so", async () => {
	// Arrange
	let sent = 0;
	server.use(
		getUpdateProjectMockHandler(() => {
			sent += 1;
			return getGetProjectResponseMock({ name: "GB zonal", network_count: 2 });
		}),
	);
	await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename project" }),
	);
	const name = dialog.getByLabelText("Name");
	const stop = failIndexedDbKeyReads();

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "GB zonal");
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));

	// Assert
	expect(
		await dialog.findByText(
			`This browser could not read the drafts of ${NAME}. Try again.`,
		),
	).toBeVisible();
	expect(sent).toBe(0);
	stop();
});

test("a rename moves the project's drafts holding each network's lock", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey(NAME, "zonal"), {
		baseVersion: "v1",
		entries: [],
		series: {},
	});
	let heldWhenSent: boolean | undefined;
	server.use(
		getUpdateProjectMockHandler(async () => {
			heldWhenSent = ((await navigator.locks.query()).held ?? []).some(
				(each) => each.name === `conductor.draft/${NAME}/zonal`,
			);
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
	expect(await screen.findByText("Renamed to GB zonal")).toBeVisible();
	expect(heldWhenSent).toBe(true);
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("GB zonal", "zonal")),
	).toBeDefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey(NAME, "zonal")),
	).toBeUndefined();
});

test("a draft another tab stores while the project is renamed stays under the old name, unmoved", async () => {
	// Arrange
	server.use(
		getUpdateProjectMockHandler(() => {
			storeInIndexedDb("conductor", DRAFT_STORE, draftKey(NAME, "late"), {
				baseVersion: "v1",
				entries: [],
				series: {},
			});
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
	expect(await screen.findByText("Renamed to GB zonal")).toBeVisible();
	await act(async () => draftsSettled());
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey(NAME, "late")),
	).toBeDefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, draftKey("GB zonal", "late")),
	).toBeUndefined();
});

test("a refused rename keeps its dialog, with the server's refusal on the field and the name typed", async () => {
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
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename project" }),
	);
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "other{Enter}");

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A project named other already exists.",
	);
	expect(name).toBeInvalid();
	expect(name).toHaveValue("other");
	expect(
		screen.getByRole("link", { name: new RegExp(`^${NAME}`), hidden: true }),
	).toBeInTheDocument();
});

test("renaming a project sends project_renamed with nothing else", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getUpdateProjectMockHandler(() => {
			const renamed = getGetProjectResponseMock({ name: "GB zonal" });
			projects = [renamed];
			return renamed;
		}),
	);
	await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename project" }),
	);
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "GB zonal");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));

	// Assert
	await screen.findByText("Renamed to GB zonal");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("project_renamed");
});

test("a refused rename sends no project_renamed", async () => {
	// Arrange
	const track = startUserpilot();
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
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename project" }),
	);
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "other{Enter}");

	// Assert
	await dialog.findByRole("alert");
	expect(track).not.toHaveBeenCalled();
});

test("a delete while another tab has one of the project's networks open is not sent, and says so", async () => {
	// Arrange
	let sent = 0;
	server.use(
		getDeleteProjectMockHandler(() => {
			sent += 1;
		}),
	);
	holdElsewhere(`conductor.draft/${NAME}/zonal`);
	await openItem("Delete project…");
	const dialog = within(
		await screen.findByRole("dialog", { name: `Delete ${NAME}?` }),
	);
	await userEvent.type(dialog.getByLabelText(`Type ${NAME} to confirm`), NAME);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(
		await dialog.findByText(`Another tab has a network of ${NAME} open.`),
	).toBeVisible();
	expect(sent).toBe(0);
});

test("deleting a project sends projects_deleted with a count of one", async () => {
	// Arrange
	const track = startUserpilot();
	holding(0);
	server.use(
		getDeleteProjectMockHandler(() => {
			projects = projects.slice(1);
		}),
	);
	await openItem("Delete project…");
	const dialog = within(
		await screen.findByRole("dialog", { name: `Delete ${NAME}?` }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await screen.findByText(`Deleted ${NAME}`);
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("projects_deleted", { count: 1 });
});

test("a refused project delete sends no projects_deleted", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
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

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await dialog.findByRole("alert");
	expect(track).not.toHaveBeenCalled();
});
