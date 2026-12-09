import type { ProjectCreate } from "@tz-ps-conductor/sdk/generated/model/projectCreate";
import {
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getCreateProjectMockHandler,
	getGetProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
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

const empty = { items: [], total: 0, limit: 0, offset: 0 };

beforeEach(() => {
	server.use(
		getListRunsMockHandler(empty),
		getListProjectsMockHandler(empty),
		getListAllNetworksMockHandler(empty),
		getGetProjectMockHandler(({ params }) =>
			getGetProjectResponseMock({ name: String(params.project) }),
		),
		getListNetworksMockHandler(empty),
	);
});

async function openDialog({ keepName = false } = {}) {
	const rendered = await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(screen.getByRole("button", { name: "New project" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "New project" }),
	);
	const name = dialog.getByLabelText("Name");
	await waitFor(() => expect(name).not.toHaveValue(""));
	if (!keepName) await userEvent.clear(name);
	return { ...rendered, dialog };
}

test("the name starts as the next free Project number", async () => {
	// Arrange
	const named = (names: string[]) => ({
		...empty,
		items: names.map((name) => getGetProjectResponseMock({ name })),
		total: names.length,
	});
	server.use(
		getListProjectsMockHandler(
			named(["Project 2", "project 7", "Project 9a", "Vietnam"]),
		),
	);

	// Act
	const { dialog } = await openDialog({ keepName: true });

	// Assert
	expect(dialog.getByLabelText("Name")).toHaveValue("Project 8");
	expect(dialog.getByRole("button", { name: "Create project" })).toBeEnabled();
});

test("a project called just Project makes the suggestion Project 2", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler({
			...empty,
			items: [getGetProjectResponseMock({ name: "Project" })],
			total: 1,
		}),
	);

	// Act
	const { dialog } = await openDialog({ keepName: true });

	// Assert
	expect(dialog.getByLabelText("Name")).toHaveValue("Project 2");
});

test("the suggested name stays put when the project list changes underneath it", async () => {
	// Arrange
	const { dialog, queryClient } = await openDialog({ keepName: true });
	server.use(
		getListProjectsMockHandler({
			...empty,
			items: [getGetProjectResponseMock({ name: "Project 1" })],
			total: 1,
		}),
	);

	// Act
	await act(async () => queryClient.refetchQueries());

	// Assert
	expect(dialog.getByLabelText("Name")).toHaveValue("Project 1");
});

test("a name suggested after a slow read still fills the field once the description is typed in", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	await renderWithRouter({ initialLocation: "/" });
	server.use(
		getListProjectsMockHandler(async () => {
			await answered;
			return empty;
		}),
	);
	await userEvent.click(screen.getByRole("button", { name: "New project" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "New project" }),
	);
	await userEvent.type(dialog.getByLabelText("Description"), "Coal exit");

	// Act
	answer();

	// Assert
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("Project 1"),
	);
	expect(dialog.getByRole("button", { name: "Create project" })).toBeEnabled();
});

test("the suggested name counts the projects past the first page of 200", async () => {
	// Arrange
	const names = Array.from({ length: 201 }, (_, i) => `Project ${i + 1}`);
	server.use(
		getListProjectsMockHandler(({ request }) => {
			const offset = Number(new URL(request.url).searchParams.get("offset"));
			const items = names
				.slice(offset, offset + 200)
				.map((name) => getGetProjectResponseMock({ name }));
			return { items, total: names.length, limit: 200, offset };
		}),
	);

	// Act
	const { dialog } = await openDialog({ keepName: true });

	// Assert
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("Project 202"),
	);
});

test("Cancel discards what was typed, so the dialog opens fresh", async () => {
	// Arrange
	const { dialog } = await openDialog({ keepName: true });
	await userEvent.type(dialog.getByLabelText("Name"), "x");
	await userEvent.type(dialog.getByLabelText("Description"), "Coal exit");
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New project" })).toBeNull(),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "New project" }));

	// Assert
	const reopened = within(
		await screen.findByRole("dialog", { name: "New project" }),
	);
	expect(reopened.getByLabelText("Name")).toHaveValue("Project 1");
	expect(reopened.getByLabelText("Description")).toHaveValue("");
});

test("typing a name and pressing Create project creates it, says so and opens it", async () => {
	// Arrange
	let sent: ProjectCreate | undefined;
	let projectReads = 0;
	server.use(
		getListProjectsMockHandler(() => {
			projectReads += 1;
			return empty;
		}),
		getCreateProjectMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetProjectResponseMock({ name: "Vietnam" });
		}),
	);
	const { dialog, router } = await openDialog();
	const create = dialog.getByRole("button", { name: "Create project" });
	expect(create).toBeDisabled();
	await userEvent.type(dialog.getByLabelText("Name"), " Vietnam ");
	await userEvent.type(dialog.getByLabelText("Description"), " Coal exit ");
	const readsBefore = projectReads;

	// Act
	await userEvent.click(create);

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Vietnam"),
	);
	expect(sent).toEqual({ name: "Vietnam", description: "Coal exit" });
	expect(await screen.findByText("Vietnam created")).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New project" })).toBeNull(),
	);
	await act(async () => router.history.back());
	await waitFor(() => expect(projectReads).toBeGreaterThan(readsBefore));
});

test("Enter in the name field submits", async () => {
	// Arrange
	server.use(
		getCreateProjectMockHandler(getGetProjectResponseMock({ name: "Vietnam" })),
	);
	const { dialog, router } = await openDialog();

	// Act
	await userEvent.type(dialog.getByLabelText("Name"), "Vietnam{Enter}");

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Vietnam"),
	);
});

test("Enter in the description submits, and Shift+Enter starts a new line", async () => {
	// Arrange
	let sent: ProjectCreate | undefined;
	server.use(
		getCreateProjectMockHandler(async ({ request }) => {
			sent = await request.json();
			return getGetProjectResponseMock({ name: "Vietnam" });
		}),
	);
	const { dialog, router } = await openDialog();
	await userEvent.type(dialog.getByLabelText("Name"), "Vietnam");

	// Act
	await userEvent.type(
		dialog.getByLabelText("Description"),
		"Coal{Shift>}{Enter}{/Shift}exit{Enter}",
	);

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Vietnam"),
	);
	expect(sent?.description).toBe("Coal\nexit");
});

test("Enter in the description sends nothing while the name is blank", async () => {
	// Arrange
	let posts = 0;
	server.use(
		getCreateProjectMockHandler(() => {
			posts += 1;
			return getGetProjectResponseMock({ name: "x" });
		}),
	);
	const { dialog } = await openDialog();
	await userEvent.type(dialog.getByLabelText("Name"), "  ");

	// Act
	await userEvent.type(dialog.getByLabelText("Description"), "Coal{Enter}");

	// Assert
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(posts).toBe(0);
	expect(dialog.getByLabelText("Description")).toHaveValue("Coal");
});

test("the dialog stays open while the project is being created, and one request is sent", async () => {
	// Arrange
	let posts = 0;
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getCreateProjectMockHandler(async () => {
			posts += 1;
			await answered;
			return getGetProjectResponseMock({ name: "Vietnam" });
		}),
	);
	const { dialog, router } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await userEvent.type(name, "Vietnam{Enter}");
	await waitFor(() => expect(posts).toBe(1));

	// Act
	await userEvent.type(name, "{Enter}");
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.getByRole("dialog", { name: "New project" })).toBeVisible();
	expect(dialog.queryByRole("button", { name: "Close" })).toBeNull();
	answer();
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Vietnam"),
	);
	expect(posts).toBe(1);
});

test("a taken name answered after the name changed shows the refusal, not on the new name", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		http.post("*/projects", async () => {
			await answered;
			return HttpResponse.json(
				{ type: "/problems/project-exists", status: 409, detail: "taken" },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);
	const { dialog } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await userEvent.type(name, "Vietnam{Enter}");
	await userEvent.clear(name);
	await userEvent.type(name, "Thailand");

	// Act
	answer();

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent("taken");
	expect(name).toBeValid();
	expect(name).toHaveValue("Thailand");
});

test("a taken name shows its error on the name field and keeps what was typed", async () => {
	// Arrange
	server.use(
		http.post("*/projects", () =>
			HttpResponse.json(
				{ type: "/problems/project-exists", status: 409, detail: "taken" },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	const { dialog, router } = await openDialog();
	const name = dialog.getByLabelText("Name");
	await userEvent.type(name, "Vietnam");
	await userEvent.type(dialog.getByLabelText("Description"), "Coal exit");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create project" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A project of that name already exists.",
	);
	expect(name).toBeInvalid();
	expect(name).toBeRequired();
	expect(name).toHaveAccessibleDescription(
		"A project of that name already exists.",
	);
	expect(name).toHaveValue("Vietnam");
	expect(dialog.getByLabelText("Description")).toHaveValue("Coal exit");
	expect(router.history.location.pathname).toBe("/");
});

test("another refusal shows the server's detail and keeps the dialog open", async () => {
	// Arrange
	server.use(
		http.post("*/projects", () =>
			HttpResponse.json(
				{ type: "/problems/invalid-name", status: 422, detail: "No slashes." },
				{
					status: 422,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	const { dialog } = await openDialog();
	await userEvent.type(dialog.getByLabelText("Name"), "a/b");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create project" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent("No slashes.");
});

test("creating a project sends project_created from the dialog", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getCreateProjectMockHandler(() =>
			getGetProjectResponseMock({ name: "Vietnam" }),
		),
	);
	const { dialog } = await openDialog();
	await userEvent.type(dialog.getByLabelText("Name"), "Vietnam");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create project" }));

	// Assert
	await screen.findByText("Vietnam created");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("project_created", { source: "dialog" });
});

test("a refused project sends no project_created", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.post("*/projects", () =>
			HttpResponse.json(
				{ status: 500, detail: "No." },
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	const { dialog } = await openDialog();
	await userEvent.type(dialog.getByLabelText("Name"), "Vietnam");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Create project" }));

	// Assert
	await dialog.findByRole("alert");
	expect(track).not.toHaveBeenCalled();
});
