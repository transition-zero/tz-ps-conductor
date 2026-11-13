import type { ProjectCreate } from "@tz-ps-composer/sdk/generated/model/projectCreate";
import { getListAllNetworksMockHandler } from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getCreateProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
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

const empty = { items: [], total: 0, limit: 0, offset: 0 };

beforeEach(() => {
	server.use(
		getListRunsMockHandler(empty),
		getListProjectsMockHandler(empty),
		getListAllNetworksMockHandler(empty),
	);
});

async function openDialog() {
	const rendered = await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(screen.getByRole("button", { name: "New project" }));
	return {
		...rendered,
		dialog: within(await screen.findByRole("dialog", { name: "New project" })),
	};
}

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
	await userEvent.type(dialog.getByLabelText("Description"), "Coal exit");
	const readsBefore = projectReads;

	// Act
	await userEvent.click(create);

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe("/projects/Vietnam"),
	);
	expect(sent).toEqual({ name: "Vietnam", description: "Coal exit" });
	expect(await screen.findByText("Vietnam created")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "New project" })).toBeNull();
	expect(projectReads).toBeGreaterThan(readsBefore);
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
	expect(
		await dialog.findByText("A project of that name already exists."),
	).toBeVisible();
	expect(name).toBeInvalid();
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
