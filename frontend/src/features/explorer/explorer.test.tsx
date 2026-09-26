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
	const names = (await tree().findAllByRole("link")).map(
		(link) => link.textContent,
	);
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
		(await tree().findAllByRole("link")).map((link) => link.textContent),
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
	expect(
		await tree().findByRole("link", { name: "Iberia 2035" }),
	).toHaveAttribute("aria-current", "page");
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
	await tree().findByRole("link", { name: "Sandbox" });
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

test("while the first page loads the rail shows skeleton rows", async () => {
	// Arrange
	let release = () => {};
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get("*/projects", async () => {
			await released;
			return HttpResponse.json(projectPage([project("_unassigned")]));
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(
		tree().getByRole("status", { name: "Loading projects" }),
	).toBeInTheDocument();
	expect(screen.getByRole("heading", { name: "Projects" })).toBeInTheDocument();
	release();
	expect(
		await tree().findByRole("link", { name: "<No Project>" }),
	).toBeInTheDocument();
});

function failTheListing() {
	server.use(
		http.get("*/projects", () =>
			HttpResponse.json(
				{
					type: "/problems/internal",
					title: "Internal",
					status: 500,
					detail: "boom",
				},
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
}

test("a failed listing shows an error in the rail and leaves the shell standing", async () => {
	// Arrange
	failTheListing();

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(
		await tree().findByText("Projects could not be loaded."),
	).toBeInTheDocument();
	expect(screen.getByRole("complementary")).toBeInTheDocument();
	expect(
		screen.getByRole("navigation", { name: "breadcrumb" }),
	).toBeInTheDocument();
	expect(screen.getByRole("heading", { name: "Projects" })).toBeInTheDocument();
});

test("Try again reloads a listing that failed", async () => {
	// Arrange
	failTheListing();
	await renderWithRouter({ initialLocation: "/projects" });
	const retry = await tree().findByRole("button", { name: "Try again" });
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Acme")]),
		),
	);

	// Act
	await userEvent.click(retry);

	// Assert
	expect(await tree().findByRole("link", { name: "Acme" })).toBeInTheDocument();
});
