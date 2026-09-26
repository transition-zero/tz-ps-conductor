import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { getListNetworksMockHandler } from "#/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "#/sdk/generated/projects/projects.msw";
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import { renderWithRouter, screen, userEvent, within } from "#/test/render";
import { server } from "#/test/server";

function tree() {
	return within(screen.getByRole("navigation", { name: "Projects" }));
}

test("<No Project> comes first, then the projects in the API's order", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("Acme"), project("_unassigned"), project("beta")]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	const names = tree()
		.getAllByRole("link")
		.map((link) => link.textContent);
	expect(names).toEqual(["<No Project>", "Acme", "beta"]);
	expect(tree().queryByText("_unassigned")).not.toBeInTheDocument();
});

test("the tree reads pages of the listing until it has the total", async () => {
	// Arrange
	const firstPage = Array.from({ length: 200 }, (_, i) =>
		project(`project-${String(i).padStart(3, "0")}`),
	);
	const offsets: string[] = [];
	server.use(
		http.get("*/projects", ({ request }) => {
			const offset = new URL(request.url).searchParams.get("offset") ?? "0";
			offsets.push(offset);
			return HttpResponse.json(
				offset === "0"
					? projectPage(firstPage, { total: 201 })
					: projectPage([project("the-last-one")], { total: 201, offset: 200 }),
			);
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/_unassigned" });

	// Assert
	expect(
		await tree().findByRole("link", { name: "the-last-one" }),
	).toBeInTheDocument();
	expect(offsets.sort()).toEqual(["0", "200"]);
});

test("a warehouse with no projects shows <No Project> and says so", async () => {
	// Arrange
	server.use(getListProjectsMockHandler(projectPage([project("_unassigned")])));

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(
		tree()
			.getAllByRole("link")
			.map((link) => link.textContent),
	).toEqual(["<No Project>"]);
	expect(tree().getByText("No projects yet.")).toBeInTheDocument();
});

test("the current project is selected and expanded to its networks", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getListNetworksMockHandler(
			networkPage([
				network("Iberia 2035", "iberia-base"),
				network("Iberia 2035", "iberia-highvre"),
			]),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });

	// Assert
	expect(tree().getByRole("link", { name: "Iberia 2035" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	expect(
		await tree().findByRole("link", { name: "iberia-highvre" }),
	).toBeInTheDocument();
	expect(tree().getByText("2")).toBeInTheDocument();
});

test("on a network's page the network is selected, not its project", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getListNetworksMockHandler(
			networkPage([network("Iberia 2035", "iberia-base")]),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});

	// Assert
	expect(
		await tree().findByRole("link", { name: "iberia-base" }),
	).toHaveAttribute("aria-current", "page");
	expect(tree().getByRole("link", { name: "Iberia 2035" })).not.toHaveAttribute(
		"aria-current",
	);
});

test("expanding a project loads its networks once and shows the count", async () => {
	// Arrange
	let requests = 0;
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getListNetworksMockHandler(() => {
			requests += 1;
			return networkPage([network("Sandbox", "scratch")]);
		}),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	expect(tree().queryByText("1")).not.toBeInTheDocument();

	// Act
	await userEvent.click(tree().getByRole("button", { name: "Expand Sandbox" }));

	// Assert
	expect(await tree().findByRole("link", { name: "scratch" })).toHaveAttribute(
		"href",
		"/projects/Sandbox/networks/scratch",
	);
	expect(tree().getByText("1")).toBeInTheDocument();
	expect(requests).toBe(1);
});
