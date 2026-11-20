import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { arrange, CALLIOPE, NETWORK, PYPSA } from "@/test/components";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

beforeEach(() => {
	arrange();
});

function typeList() {
	return within(screen.getByRole("navigation", { name: "Component types" }));
}

function listed() {
	return typeList()
		.getAllByRole("link")
		.map((link) => link.textContent);
}

test("/components lands on the first type the network holds, by section and rank", async () => {
	// Arrange
	arrange({ counts: { lines: 0, links: 4, generators: 2 } });

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components`,
	});

	// Assert
	expect(router.state.location.pathname).toBe(`${NETWORK}/components/links`);
	expect(
		await screen.findByRole("heading", { level: 1, name: "Links" }),
	).toBeVisible();
});

test("/components on a network that holds nothing lands on its first listed type", async () => {
	// Arrange
	arrange({ counts: {} });

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components`,
	});

	// Assert
	expect(router.state.location.pathname).toBe(`${NETWORK}/components/buses`);
});

test("an earlier version's /components lands on the first type that version holds", async () => {
	// Arrange
	arrange({ counts: { buses: 3 }, versionCounts: { generators: 5 } });

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components`,
	});

	// Assert
	expect(router.state.location.pathname).toBe(
		`${NETWORK}/versions/v3/components/generators`,
	);
});

test("the type list draws the sections in order, each type with its count", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Buses" });
	expect(
		typeList()
			.getAllByRole("button", { expanded: true })
			.map((button) => button.textContent),
	).toEqual(["Nodes", "Branches", "Supply and demand", "Storage", "Network"]);
	expect(listed()).toEqual([
		"Buses20",
		"Lines0",
		"Links31",
		"Transformers2",
		"Generators20",
		"Loads20",
		"Storage units0",
		"Carriers6",
		"Global constraints0",
	]);
});

test("Advanced fields lists every type, a standard-type table indented after its parent", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByRole("heading", { level: 1, name: "Buses" });

	// Act
	await userEvent.click(
		typeList().getByRole("button", { name: "Advanced fields" }),
	);

	// Assert
	expect(listed()).toEqual([
		"Buses20",
		"Shunt impedances0",
		"Lines0",
		"Line types0",
		"Links31",
		"Processes0",
		"Transformers2",
		"Transformer types0",
		"Generators20",
		"Loads20",
		"Storage units0",
		"Stores0",
		"Carriers6",
		"Global constraints0",
		"Shapes0",
	]);
	expect(typeList().getByRole("link", { name: /Line types/ })).toHaveAttribute(
		"data-child",
	);
	expect(typeList().getByRole("link", { name: /^Lines/ })).not.toHaveAttribute(
		"data-child",
	);
	expect(
		typeList().getByRole("button", { name: "Advanced fields" }),
	).toHaveAttribute("aria-expanded", "true");
});

test("a section's header folds its types away and back", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByRole("heading", { level: 1, name: "Buses" });
	const branches = typeList().getByRole("button", { name: "Branches" });

	// Act
	await userEvent.click(branches);

	// Assert
	expect(branches).toHaveAttribute("aria-expanded", "false");
	expect(typeList().queryByRole("link", { name: /^Links/ })).toBeNull();

	// Act
	await userEvent.click(branches);

	// Assert
	expect(typeList().getByRole("link", { name: /^Links/ })).toBeVisible();
});

test("the shown type is the current one in the list, and another opens on a click", async () => {
	// Arrange
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/buses`,
	});
	await screen.findByRole("heading", { level: 1, name: "Buses" });

	// Act
	await userEvent.click(typeList().getByRole("link", { name: /^Generators/ }));

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "Generators" }),
	).toBeVisible();
	expect(router.state.location.pathname).toBe(
		`${NETWORK}/components/generators`,
	);
	expect(typeList().getByRole("link", { name: /^Generators/ })).toHaveAttribute(
		"aria-current",
		"page",
	);
	expect(typeList().getByRole("link", { name: /^Buses/ })).not.toHaveAttribute(
		"aria-current",
	);
});

test("a type behind Advanced fields that the URL opens is listed", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/shapes` });

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Shapes" });
	expect(typeList().getByRole("link", { name: /^Shapes/ })).toHaveAttribute(
		"aria-current",
		"page",
	);
});

test.each([
	...PYPSA.map(
		({ url_token }) => ["PyPSA", url_token, "pypsa", PYPSA] as const,
	),
	...CALLIOPE.map(
		({ url_token }) => ["Calliope", url_token, "calliope", CALLIOPE] as const,
	),
])("a %s network's type opens: %s", async (_, token, framework, types) => {
	// Arrange
	arrange({ framework, types });

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/${token}`,
	});

	// Assert
	await screen.findByRole("heading", { level: 1 });
	const current = typeList().getByRole("link", { current: "page" });
	const label = (current.textContent ?? "").replace(/[\d,]+$/, "");
	expect(screen.getByRole("heading", { level: 1, name: label })).toBeVisible();
	expect(screen.getByRole("region", { name: label })).toBeVisible();
});

test("a Calliope network's list holds its own sections", async () => {
	// Arrange
	arrange({
		framework: "calliope",
		types: CALLIOPE,
		counts: { nodes: 6, techs: 9, tech_nodes: 31 },
	});

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/techs` });

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Techs" });
	expect(
		typeList()
			.getAllByRole("button", { expanded: true })
			.map((button) => button.textContent),
	).toEqual(["Nodes", "Technologies"]);
	expect(listed()).toEqual(["Nodes6", "Techs9", "Tech nodes31"]);
});

test("a type the framework does not have shows Page not found inside the shell", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/widgets` });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
	expect(screen.getByRole("banner")).toBeInTheDocument();
});

test("while the rows load, the card names the type and its count over skeleton rows", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			delay("infinite"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	const table = await screen.findByRole("region", { name: "Generators" });
	expect(
		within(table).getByRole("heading", { level: 1, name: "Generators" }),
	).toBeVisible();
	expect(within(table).getByText("20")).toBeVisible();
	expect(table).toHaveAttribute("aria-busy", "true");
});

test("a read that failed says so in the card, and Try again reads it again", async () => {
	// Arrange
	let answer = 503;
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			answer === 503
				? HttpResponse.json(
						{
							type: "about:blank",
							title: "Unavailable",
							status: 503,
							detail: "The store did not answer.",
						},
						{ status: 503 },
					)
				: HttpResponse.json({
						version_id: "v7",
						items: [{ component_type: "Generator", name: "G1" }],
						total: 1,
						limit: null,
						offset: 0,
					}),
		),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	const table = await screen.findByRole("region", { name: "Generators" });
	expect(
		await within(table).findByText("The store did not answer."),
	).toBeVisible();
	expect(within(table).getByRole("alert")).toHaveTextContent(
		"The generators could not be read",
	);

	// Act
	answer = 200;
	await userEvent.click(
		within(table).getByRole("button", { name: "Try again" }),
	);

	// Assert
	await waitFor(() => expect(within(table).queryByRole("alert")).toBeNull());
	expect(await within(table).findByText("G1")).toBeVisible();
});

test("an earlier version's page lists that version's counts", async () => {
	// Arrange
	arrange({ counts: { generators: 58 }, versionCounts: { generators: 57 } });

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators`,
	});

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Generators" });
	expect(listed()).toContain("Generators57");
	expect(typeList().getByRole("link", { name: /^Loads/ })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v3/components/loads`,
	);
});
