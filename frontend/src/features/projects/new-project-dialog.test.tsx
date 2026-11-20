import {
	getCreateProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { HttpResponse, http } from "msw";
import { describe, expect, test } from "vitest";
import { project, projectPage } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

// The name field opens holding a suggested name; a test types over it.
async function typeName(dialog: HTMLElement, text: string) {
	const field = within(dialog).getByLabelText("Name");
	await userEvent.clear(field);
	await userEvent.type(field, text);
}

async function openDialog() {
	await renderWithRouter({ initialLocation: "/projects" });
	await userEvent.click(
		await within(screen.getByRole("banner")).findByRole("button", {
			name: "New project",
		}),
	);
	return screen.findByRole("dialog", { name: "New project" });
}

test("a refusal because the name is taken is shown on the name field", async () => {
	// Arrange
	server.use(
		http.post("*/projects", () =>
			problemResponse(
				409,
				"project-exists",
				"A project named Sandbox already exists.",
			),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Sandbox{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("A project named Sandbox already exists."),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Name")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	expect(within(dialog).getByLabelText("Name")).toHaveAccessibleDescription(
		"A project named Sandbox already exists.",
	);
	expect(within(dialog).queryByText("Optional.")).not.toBeInTheDocument();
});

test("a refusal is announced as an alert when it appears", async () => {
	// Arrange
	server.use(
		http.post("*/projects", () =>
			problemResponse(
				409,
				"project-exists",
				"A project named Sandbox already exists.",
			),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Sandbox{Enter}");

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"A project named Sandbox already exists.",
	);
});

test("a warning is announced as a status when it appears", async () => {
	// Arrange
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Iberia 2035 ");

	// Assert
	expect(within(dialog).getByRole("status")).toHaveTextContent(
		"The spaces at the start and end will be removed.",
	);
	expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
});

test("a created project is announced, listed and opened", async () => {
	// Arrange
	let listed = [project("_unassigned"), project("Sandbox")];
	server.use(
		getListProjectsMockHandler(() => projectPage(listed)),
		getCreateProjectMockHandler(async ({ request }) => {
			const body = (await request.json()) as {
				name: string;
				description: string;
			};
			const created = project(body.name, { description: body.description });
			listed = [...listed, created];
			return created;
		}),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Iberia 2035");
	await userEvent.type(within(dialog).getByLabelText("Description"), "Hourly");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Create project" }),
	);

	// Assert
	expect(await screen.findByText("Created Iberia 2035.")).toBeInTheDocument();
	expect(
		await screen.findByRole("heading", { name: "Iberia 2035" }),
	).toBeInTheDocument();
	expect(
		within(screen.getByRole("navigation", { name: "Projects" })).getByRole(
			"link",
			{ name: "Iberia 2035" },
		),
	).toBeInTheDocument();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("the dialog stays open until a create in flight settles", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getCreateProjectMockHandler(async () => {
			await held;
			return project("Iberia 2035");
		}),
	);
	const dialog = await openDialog();
	await typeName(dialog, "Iberia 2035{Enter}");
	await within(dialog).findByRole("button", { name: "Creating…" });

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	expect(screen.getByRole("dialog", { name: "New project" })).toBe(dialog);
	expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
	release();
	expect(
		await screen.findByRole("heading", { name: "Iberia 2035" }),
	).toBeInTheDocument();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("after a refusal the dialog closes on Escape", async () => {
	// Arrange
	server.use(
		http.post("*/projects", () =>
			problemResponse(
				503,
				"storage-unavailable",
				"The warehouse is unreachable.",
			),
		),
	);
	const dialog = await openDialog();
	await typeName(dialog, "Acme{Enter}");
	await within(dialog).findByText("The warehouse is unreachable.");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
});

describe.each([
	["", "Enter a name"],
	["a\tb", "A name cannot contain control characters"],
	["_unassigned", "This name is reserved"],
	["north/south", "A name cannot contain /, ? or #"],
	["   ", "Enter a name"],
	["..", "A name cannot be . or .."],
])("the name %j", (name, message) => {
	test(`is refused before it is sent: ${message}`, async () => {
		// Arrange
		let posted = false;
		server.use(
			http.post("*/projects", () => {
				posted = true;
				return HttpResponse.json(project(name), { status: 201 });
			}),
		);
		const dialog = await openDialog();

		// Act
		await typeName(dialog, `${name}{Enter}`);

		// Assert
		expect(await within(dialog).findByText(message)).toBeInTheDocument();
		expect(posted).toBe(false);
	});
});

test("a validation refusal is shown on the field its location names", async () => {
	// Arrange
	server.use(
		http.post("*/projects", () =>
			problemResponse(422, "validation-failed", "The request is invalid.", {
				errors: [{ location: "body.name", message: "Name is too long" }],
			}),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Long{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("Name is too long"),
	).toBeInTheDocument();
});

test("a validation refusal with malformed errors shows its detail", async () => {
	// Arrange
	server.use(
		http.post("*/projects", () =>
			problemResponse(422, "validation-failed", "The request is invalid.", {
				errors: [null],
			}),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Long{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("The request is invalid."),
	).toBeInTheDocument();
});

test("a refusal no field owns is shown at the top of the form", async () => {
	// Arrange
	server.use(
		http.post("*/projects", () =>
			problemResponse(
				503,
				"storage-unavailable",
				"The warehouse is unreachable.",
			),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Acme{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("The warehouse is unreachable."),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Name")).not.toHaveAttribute(
		"aria-invalid",
		"true",
	);
});

test("pressing Enter twice in the name creates the project once", async () => {
	// Arrange
	let posts = 0;
	server.use(
		getCreateProjectMockHandler(async () => {
			posts += 1;
			await new Promise((resolve) => setTimeout(resolve, 50));
			return project("Acme");
		}),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Acme{Enter}{Enter}");

	// Assert
	expect(await screen.findByText("Created Acme.")).toBeInTheDocument();
	expect(posts).toBe(1);
});

test("pressing Enter twice in the description creates the project once", async () => {
	// Arrange
	let posts = 0;
	server.use(
		getCreateProjectMockHandler(async () => {
			posts += 1;
			await new Promise((resolve) => setTimeout(resolve, 50));
			return project("Acme");
		}),
	);
	const dialog = await openDialog();
	await typeName(dialog, "Acme");

	// Act
	await userEvent.type(
		within(dialog).getByLabelText("Description"),
		"Hourly{Enter}{Enter}",
	);

	// Assert
	expect(await screen.findByText("Created Acme.")).toBeInTheDocument();
	expect(posts).toBe(1);
});

test("the name field suggests the next New project number", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(() =>
			projectPage([
				project("_unassigned"),
				project("New project"),
				project("new project 7"),
				project("New project 3"),
				project("New project draft"),
			]),
		),
	);

	// Act
	const dialog = await openDialog();

	// Assert
	expect(within(dialog).getByLabelText("Name")).toHaveValue("New project 8");
});

test("a dialog opened before the listing loads follows it once it arrives", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListProjectsMockHandler(async () => {
			await held;
			return projectPage([project("_unassigned"), project("New project 1")]);
		}),
		http.get("*/projects/:project", () =>
			problemResponse(404, "project-not-found", "No project 'Missing'."),
		),
	);
	await renderWithRouter({ initialLocation: "/projects/Missing" });
	await userEvent.click(
		await within(screen.getByRole("main")).findByRole("button", {
			name: "New project",
		}),
	);
	const dialog = await screen.findByRole("dialog", { name: "New project" });

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("New project 2"),
	);

	// Act
	await typeName(dialog, "new project 1");
	await userEvent.tab();

	// Assert
	expect(
		within(dialog).getByText("A project named New project 1 already exists."),
	).toBeInTheDocument();
});

test("with no New project yet the suggestion is New project 1", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(() =>
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
	);

	// Act
	const dialog = await openDialog();

	// Assert
	expect(within(dialog).getByLabelText("Name")).toHaveValue("New project 1");
});

test("spaces around the name are warned about and trimmed before it is sent", async () => {
	// Arrange
	let sent: { name: string } | undefined;
	server.use(
		getCreateProjectMockHandler(async ({ request }) => {
			sent = (await request.json()) as { name: string };
			return project(sent.name);
		}),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, " Iberia 2035 ");

	// Assert
	expect(
		within(dialog).getByText(
			"The spaces at the start and end will be removed.",
		),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Name")).not.toBeInvalid();

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Create project" }),
	);

	// Assert
	expect(await screen.findByText("Created Iberia 2035.")).toBeInTheDocument();
	expect(sent?.name).toBe("Iberia 2035");
});

test("a field's message shows on hovering its icon or on keyboard focus, not on a click", async () => {
	// Arrange
	const message = "The spaces at the start and end will be removed.";
	const tooltip = () =>
		screen.queryByText(message, { selector: "[data-slot=tooltip-content]" });
	const dialog = await openDialog();
	await typeName(dialog, " Iberia 2035 ");
	const name = within(dialog).getByLabelText("Name");
	expect(tooltip()).not.toBeInTheDocument();

	// Act
	await userEvent.tab();
	await userEvent.tab({ shift: true });

	// Assert
	expect(name).toHaveFocus();
	await waitFor(() => expect(tooltip()).toBeInTheDocument());

	// Act
	await userEvent.tab();

	// Assert
	await waitFor(() => expect(tooltip()).not.toBeInTheDocument());

	// Act
	await userEvent.click(name);

	// Assert
	expect(tooltip()).not.toBeInTheDocument();

	// Act
	await userEvent.hover(
		name.parentElement?.querySelector(
			"[data-slot=tooltip-trigger]",
		) as HTMLElement,
	);

	// Assert
	await waitFor(() => expect(tooltip()).toBeInTheDocument());
});

test("a name already in use in any case is refused before it is sent", async () => {
	// Arrange
	let posted = false;
	server.use(
		getListProjectsMockHandler(() =>
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		http.post("*/projects", () => {
			posted = true;
			return HttpResponse.json(project("sandbox"), { status: 201 });
		}),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, " sandbox{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("A project named Sandbox already exists."),
	).toBeInTheDocument();
	expect(posted).toBe(false);
});

test("a created project sends project_created once, with no name", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getCreateProjectMockHandler(project("Iberia 2035")),
		getListProjectsMockHandler(projectPage([project("_unassigned")])),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Iberia 2035");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Create project" }),
	);

	// Assert
	await screen.findByText("Created Iberia 2035.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("project_created");
});

test("a refused create sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.post("*/projects", () =>
			problemResponse(409, "project-exists", "A project named Sandbox exists."),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Sandbox{Enter}");

	// Assert
	await within(dialog).findByText("A project named Sandbox exists.");
	expect(track).not.toHaveBeenCalled();
});
