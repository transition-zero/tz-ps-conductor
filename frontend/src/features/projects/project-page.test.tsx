import { http } from "msw";
import { expect, test } from "vitest";
import {
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
	getUpdateProjectMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import {
	type network,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import { renderWithRouter, screen, userEvent } from "#/test/render";
import { server } from "#/test/server";

function projectWith(name: string, networks: ReturnType<typeof network>[]) {
	const record = project(name, { description: "Hourly ES+PT" });
	server.use(
		getListProjectsMockHandler(projectPage([project("_unassigned"), record])),
		getGetProjectMockHandler(record),
		getListNetworksMockHandler(networkPage(networks)),
		getListNetworkVersionsMockHandler({ items: [] }),
	);
	return record;
}

test("the description saves on Enter", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	let sent: unknown;
	server.use(
		getUpdateProjectMockHandler(async ({ request }) => {
			sent = await request.json();
			return project("Iberia 2035", { description: "Hourly, high VRE" });
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Edit description" }),
	);
	await userEvent.clear(screen.getByRole("textbox", { name: "Description" }));
	await userEvent.keyboard("Hourly, high VRE{Enter}");

	// Assert
	expect(sent).toEqual({ description: "Hourly, high VRE" });
	expect(
		await screen.findByRole("button", { name: "Edit description" }),
	).toHaveTextContent("Hourly, high VRE");
});

test("a refused description reverts and says why", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	server.use(
		http.patch("*/projects/:project", () =>
			problemResponse(
				503,
				"storage-unavailable",
				"The warehouse is unreachable.",
			),
		),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Edit description" }),
	);
	await userEvent.keyboard(" and more{Enter}");

	// Assert
	expect(
		await screen.findByText("The warehouse is unreachable."),
	).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Edit description" }),
	).toHaveTextContent("Hourly ES+PT");
});

test("clearing the description saves an empty one, and an unchanged one saves nothing", async () => {
	// Arrange
	projectWith("Iberia 2035", []);
	const sent: unknown[] = [];
	server.use(
		getUpdateProjectMockHandler(async ({ request }) => {
			sent.push(await request.json());
			return project("Iberia 2035", { description: "" });
		}),
	);
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	const edit = await screen.findByRole("button", { name: "Edit description" });

	// Act
	await userEvent.click(edit);
	await userEvent.keyboard("{Enter}");
	await userEvent.click(
		screen.getByRole("button", { name: "Edit description" }),
	);
	await userEvent.clear(screen.getByRole("textbox", { name: "Description" }));
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByRole("button", { name: "Edit description" }),
	).toHaveTextContent("No description");
	expect(sent).toEqual([{ description: "" }]);
});

test("<No Project> has no description editor", async () => {
	// Arrange
	server.use(
		getGetProjectMockHandler(project("_unassigned")),
		getListNetworksMockHandler(networkPage([])),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/_unassigned" });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "<No Project>" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Edit description" }),
	).not.toBeInTheDocument();
});

test("a missing project renders the not-found state naming it", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project", () =>
			problemResponse(404, "project-not-found", "no project 'Ghost'"),
		),
		http.get("*/projects/:project/networks", () =>
			problemResponse(404, "project-not-found", "no project 'Ghost'"),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Ghost" });

	// Assert
	expect(await screen.findByText("Project not found")).toBeInTheDocument();
	expect(
		screen.getByText("Ghost", { selector: "[data-slot=empty-description]" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("link", { name: "Go to Projects" }),
	).toBeInTheDocument();
});

test("a name that needs escaping reaches the API intact", async () => {
	// Arrange
	const requested: string[] = [];
	server.use(
		http.get("*/projects/:project", ({ params }) => {
			requested.push(String(params.project));
			return Response.json(project("50% RES + Việt Nam"));
		}),
		getListNetworksMockHandler(networkPage([])),
	);

	// Act
	await renderWithRouter({
		initialLocation: `/projects/${encodeURIComponent("50% RES + Việt Nam")}`,
	});

	// Assert
	expect(
		await screen.findByRole("heading", { name: "50% RES + Việt Nam" }),
	).toBeInTheDocument();
	expect(requested).toEqual(["50% RES + Việt Nam"]);
});
