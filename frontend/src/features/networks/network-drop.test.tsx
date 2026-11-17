import { getGetCapabilitiesMockHandler } from "@tz-ps-composer/sdk/generated/capabilities/capabilities.msw";
import type { NetworkImport } from "@tz-ps-composer/sdk/generated/model/networkImport";
import { getListNetworksMockHandler } from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getCreateProjectMockHandler,
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getGetRunMockHandler } from "@tz-ps-composer/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { directory, drop, fakeFile } from "#/test/drop";
import {
	capabilitiesWithFormats,
	fileFormat,
	network,
	networkImport,
	networkPage,
	project,
	projectPage,
	run,
} from "#/test/fixtures";
import {
	type ReservedListing,
	serveIberiaWithBase,
	serveReservedListing,
} from "#/test/networks";
import { problemResponse } from "#/test/problem";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

afterEach(() => {
	vi.useRealTimers();
});

interface Sent {
	project: string;
	name: string | null;
	format: string | null;
	fileName: string | null;
}

// A toast's action is clicked with fireEvent: userEvent's pointerdown reaches Sonner,
// which calls setPointerCapture, and jsdom has none.

// Each upload is accepted as import i-<n>; `ends(n, name)` says how it ends.
function arrangeUploads(
	ends: (n: number, name: string) => Partial<NetworkImport>,
) {
	const sent: Sent[] = [];
	server.use(
		http.post(
			"*/projects/:project/networks:import",
			async ({ request, params }) => {
				const body = await request.text();
				const query = new URL(request.url).searchParams;
				sent.push({
					project: params.project as string,
					name: query.get("name"),
					format: query.get("format"),
					fileName: /name="file"; filename="([^"]*)"/.exec(body)?.[1] ?? null,
				});
				return HttpResponse.json(
					networkImport(`i-${sent.length}`, {
						project: params.project as string,
						name: query.get("name") ?? "",
					}),
					{ status: 202 },
				);
			},
		),
		http.get("*/imports/:id", ({ params }) => {
			const n = Number((params.id as string).slice(2));
			const name = sent[n - 1]?.name ?? "";
			return HttpResponse.json(
				networkImport(params.id as string, {
					project: sent[n - 1]?.project ?? "Sandbox",
					name,
					...ends(n, name),
				}),
			);
		}),
	);
	return sent;
}

function succeeded(projectName: string) {
	return (_n: number, name: string): Partial<NetworkImport> => ({
		status: "succeeded",
		network: network(projectName, name),
	});
}

async function openShell(
	location: string,
	reserved: ReservedListing = "a network",
) {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getGetProjectMockHandler(project("Sandbox")),
		getListNetworksMockHandler(networkPage([])),
	);
	serveReservedListing(reserved);
	const rendered = await renderWithRouter({ initialLocation: location });
	await screen.findAllByRole("heading");
	return rendered;
}

function dropOnWindow(dataTransfer: object, target: Element = document.body) {
	fireEvent.dragEnter(target, { dataTransfer });
	fireEvent.dragOver(target, { dataTransfer });
	fireEvent.drop(target, { dataTransfer });
}

async function tick(ms = 2_000) {
	await act(() => vi.advanceTimersByTimeAsync(ms));
}

function toasts() {
	return document.querySelectorAll("[data-sonner-toast]");
}

test("a .nc file dropped on a project page imports into that project with one toast, and the page stays", async () => {
	// Arrange
	let listed = networkPage([network("Sandbox", "example_3")]);
	const sent = arrangeUploads((n, name) => {
		listed = networkPage([
			network("Sandbox", "example_3"),
			network("Sandbox", name),
		]);
		return succeeded("Sandbox")(n, name);
	});
	const { router } = await openShell("/projects/Sandbox");
	server.use(getListNetworksMockHandler(() => listed));

	// Act
	dropOnWindow(drop(fakeFile("example_3.nc")));

	// Assert
	expect(
		await screen.findByText("Importing example_3.nc."),
	).toBeInTheDocument();
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toEqual({
		project: "Sandbox",
		name: "example_3 2",
		format: "pypsa-netcdf",
		fileName: "example_3.nc",
	});

	// Act
	await tick();

	// Assert
	expect(await screen.findByText("Imported example_3 2.")).toBeInTheDocument();
	expect(toasts()).toHaveLength(1);
	expect(router.state.location.pathname).toBe("/projects/Sandbox");
	expect((await screen.findAllByText("example_3 2")).length).toBeGreaterThan(0);
});

test.each([
	{
		what: "a .csv file",
		file: () => fakeFile("notes.csv"),
		reason: "notes.csv is not a .nc file.",
	},
	{
		what: "a file larger than 1 GiB",
		file: () => fakeFile("big_model.nc", 2 ** 30 + 1),
		reason: "The file is larger than 1 GiB, the most the server takes.",
	},
])("a drop of $what sends no request", async ({ file, reason }) => {
	// Arrange
	const sent = arrangeUploads(succeeded("Sandbox"));
	await openShell("/projects/Sandbox");
	const dropped = file();

	// Act
	dropOnWindow(drop(dropped));

	// Assert
	expect(
		await screen.findByText(`Could not import ${dropped.name}.`),
	).toBeInTheDocument();
	expect(screen.getByText(reason)).toBeInTheDocument();
	await tick();
	expect(sent).toEqual([]);
});

test("a drop while a dialog is open imports nothing", async () => {
	// Arrange
	const sent = arrangeUploads(succeeded("Sandbox"));
	await openShell("/projects/Sandbox");
	await userEvent.click(
		(
			await screen.findAllByRole("button", { name: "New network" })
		)[0] as HTMLElement,
	);
	const dialog = await screen.findByRole("dialog", {
		name: "New network",
	});

	// Act
	dropOnWindow(drop(fakeFile("example_3.nc")));
	dropOnWindow(drop(fakeFile("other.nc")), dialog);
	await tick();

	// Assert
	expect(within(dialog).getByText("other.nc")).toBeVisible();
	expect(screen.queryByText(/^Importing/)).not.toBeInTheDocument();
	expect(sent).toEqual([]);
});

test("a .nc dropped on the Projects list asks for a project, then imports into the one chosen", async () => {
	// Arrange
	const sent = arrangeUploads(succeeded("Sandbox"));
	await openShell("/projects");
	const dataTransfer = drop(fakeFile("example_3.nc"));

	// Act
	fireEvent.dragEnter(document.body, { dataTransfer });

	// Assert
	expect(screen.getByText(/^Drop network files/)).toHaveTextContent(
		"Drop network files or a folder to import them as new networks in a project you choose",
	);

	// Act
	fireEvent.drop(document.body, { dataTransfer });

	// Assert
	const chooser = await screen.findByRole("dialog", {
		name: "Import into which project?",
	});
	expect(
		within(chooser).getByText(
			"example_3.nc becomes a new network in the project you choose.",
		),
	).toBeInTheDocument();
	expect(
		await within(chooser).findByRole("option", { name: "<No Project>" }),
	).toBeInTheDocument();
	await tick();
	expect(sent).toEqual([]);

	// Act
	await userEvent.click(
		within(chooser).getByRole("option", { name: "Sandbox" }),
	);
	await tick();

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.project).toBe("Sandbox");
	expect(await screen.findByText("Imported example_3.")).toBeInTheDocument();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("Cancel on the project chooser imports nothing", async () => {
	// Arrange
	const sent = arrangeUploads(succeeded("Sandbox"));
	await openShell("/projects");
	dropOnWindow(drop(fakeFile("example_3.nc")));
	const chooser = await screen.findByRole("dialog", {
		name: "Import into which project?",
	});

	// Act
	await userEvent.click(
		within(chooser).getByRole("button", { name: "Cancel" }),
	);
	await tick();

	// Assert
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	expect(screen.queryByText(/^Importing/)).not.toBeInTheDocument();
	expect(sent).toEqual([]);
});

const NETWORK_PAGES = [
	{
		where: "a network page",
		location: "/projects/Iberia%202035/networks/iberia-base",
	},
	{
		where: "a network's Versions page",
		location: "/projects/Iberia%202035/networks/iberia-base/versions",
	},
	{ where: "a run page", location: "/runs/r-1" },
];

const DROPS = [
	{ what: "a .nc file", data: () => drop(fakeFile("example_3.nc")) },
	{
		what: "a folder",
		data: () => drop(directory("scenarios", [fakeFile("a.nc")])),
	},
	{ what: "two files", data: () => drop(fakeFile("a.nc"), fakeFile("b.nc")) },
];

test.each(
	NETWORK_PAGES.flatMap((page) =>
		DROPS.map((dropped) => ({ ...page, ...dropped })),
	),
)(
	"$what dropped on $where imports nothing, and the toast says where to drop it",
	async ({ location, data }) => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const sent = arrangeUploads(succeeded("Iberia 2035"));
		serveIberiaWithBase();
		server.use(getGetRunMockHandler(run("r-1")));
		await renderWithRouter({ initialLocation: location });
		await screen.findAllByRole("heading", { level: 1 });
		const dataTransfer = data();

		// Act
		fireEvent.dragEnter(document.body, { dataTransfer });

		// Assert
		expect(screen.getByText(/^To import/)).toHaveTextContent(
			"To import network files as new networks, drop them on a project page or on Projects",
		);

		// Act
		fireEvent.drop(document.body, { dataTransfer });

		// Assert
		expect(await screen.findByText(/^Could not import/)).toBeInTheDocument();
		expect(
			screen.getByText(
				"To import a new network, drop it on a project page or on Projects.",
			),
		).toBeInTheDocument();
		await tick();
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(sent).toEqual([]);
	},
);

test("a name taken while the import waited offers Import as the next free name, which imports again", async () => {
	// Arrange
	let listed = networkPage([]);
	const sent = arrangeUploads((n, name) => {
		if (n === 1) {
			listed = networkPage([network("Sandbox", "example_3")]);
			return { status: "failed", failure_reason: "network-exists" };
		}
		return succeeded("Sandbox")(n, name);
	});
	await openShell("/projects/Sandbox");
	server.use(getListNetworksMockHandler(() => listed));
	dropOnWindow(drop(fakeFile("example_3.nc")));
	await waitFor(() => expect(sent).toHaveLength(1));
	await tick();

	// Act
	fireEvent.click(
		await screen.findByRole("button", { name: "Import as example_3 2" }),
	);
	await tick();

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[1]).toEqual({
		project: "Sandbox",
		name: "example_3 2",
		format: "pypsa-netcdf",
		fileName: "example_3.nc",
	});
	expect(await screen.findByText("Imported example_3 2.")).toBeInTheDocument();
});

test("a name the server refuses at the upload offers Import as the next free name", async () => {
	// Arrange
	let listed = networkPage([]);
	const sent = arrangeUploads(succeeded("Sandbox"));
	await openShell("/projects/Sandbox");
	server.use(
		getListNetworksMockHandler(() => listed),
		http.post(
			"*/projects/:project/networks:import",
			() => {
				listed = networkPage([network("Sandbox", "example_3")]);
				return problemResponse(
					409,
					"network-exists",
					"A network named example_3 already exists.",
				);
			},
			{ once: true },
		),
	);

	// Act
	dropOnWindow(drop(fakeFile("example_3.nc")));

	// Assert
	expect(
		await screen.findByText("A network named example_3 already exists."),
	).toBeInTheDocument();

	// Act
	fireEvent.click(
		await screen.findByRole("button", { name: "Import as example_3 2" }),
	);
	await tick();

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.name).toBe("example_3 2");
	expect(await screen.findByText("Imported example_3 2.")).toBeInTheDocument();
});

const CALLIOPE_NETCDF = fileFormat("calliope-netcdf", {
	framework: "Calliope",
	title: "Calliope NetCDF",
});

test("a dropped file is sent in the one format the server imports for its extension", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(capabilitiesWithFormats([CALLIOPE_NETCDF])),
	);
	const sent = arrangeUploads(succeeded("Sandbox"));
	await openShell("/projects/Sandbox");

	// Act
	dropOnWindow(drop(fakeFile("calliope_model.nc")));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.format).toBe("calliope-netcdf");
	await tick();
	expect(
		await screen.findByText("Imported calliope_model."),
	).toBeInTheDocument();
});

test("with no format the server imports, a drop says the server cannot import files", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(
			capabilitiesWithFormats([
				fileFormat("pypsa-archive", { can_import: false, can_export: true }),
			]),
		),
	);
	const sent = arrangeUploads(succeeded("Sandbox"));
	await openShell("/projects/Sandbox");

	// Act
	dropOnWindow(drop(fakeFile("example_3.nc")));

	// Assert
	expect(
		await screen.findByText("Could not import example_3.nc."),
	).toBeInTheDocument();
	expect(
		screen.getByText("This server cannot import network files."),
	).toBeInTheDocument();
	await tick();
	expect(sent).toEqual([]);
});

test("each drop reads the formats again, so a server that now imports a format takes the file", async () => {
	// Arrange
	server.use(getGetCapabilitiesMockHandler(capabilitiesWithFormats([])));
	const sent = arrangeUploads(succeeded("Sandbox"));
	await openShell("/projects/Sandbox");
	dropOnWindow(drop(fakeFile("example_3.nc")));
	expect(
		await screen.findByText("This server cannot import network files."),
	).toBeInTheDocument();
	server.use(
		getGetCapabilitiesMockHandler(
			capabilitiesWithFormats([fileFormat("pypsa-netcdf")]),
		),
	);

	// Act
	dropOnWindow(drop(fakeFile("example_3.nc")));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.format).toBe("pypsa-netcdf");
	await tick();
	expect(await screen.findByText("Imported example_3.")).toBeInTheDocument();
});

test("with no format to preselect, a drop opens the New network dialog with the file loaded", async () => {
	// Arrange
	const sent = arrangeUploads(succeeded("Sandbox"));
	server.use(
		getGetCapabilitiesMockHandler(
			capabilitiesWithFormats([
				CALLIOPE_NETCDF,
				fileFormat("other-netcdf", { framework: "Other", title: "Other" }),
			]),
		),
	);
	await openShell("/projects/Sandbox");

	// Act
	dropOnWindow(drop(fakeFile("example_3.nc")));

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "New network",
	});
	expect(
		within(dialog).getByRole("tab", { name: "Load a network" }),
	).toHaveAttribute("aria-selected", "true");
	expect(within(dialog).getByText("example_3.nc")).toBeVisible();
	expect(within(dialog).getByLabelText("Name")).toHaveValue("example_3");
	expect(within(dialog).getByLabelText("Project")).toHaveTextContent("Sandbox");
	expect(sent).toEqual([]);
});

test("a file the format cannot read offers Choose format, which opens the dialog with the file loaded", async () => {
	// Arrange
	const sent = arrangeUploads(() => ({
		status: "failed",
		failure_reason: "network-file-unreadable",
		load_failure_reason: "unreadable_content",
	}));
	await openShell("/projects/Sandbox");
	dropOnWindow(drop(fakeFile("calliope_model.nc")));
	await waitFor(() => expect(sent).toHaveLength(1));
	await tick();
	expect(
		await screen.findByText("The file is not a network PyPSA can read."),
	).toBeInTheDocument();

	// Act
	fireEvent.click(await screen.findByRole("button", { name: "Choose format" }));

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "New network",
	});
	expect(within(dialog).getByText("calliope_model.nc")).toBeVisible();
	expect(within(dialog).getByLabelText("Name")).toHaveValue("calliope_model");
});

test.each([
	{
		what: "a folder",
		data: () => drop(directory("scenarios", [fakeFile("a.nc")])),
	},
	{
		what: "two files",
		data: () => drop(fakeFile("a.nc"), fakeFile("b.nc")),
	},
])(
	"a drop of $what on the window opens the review list for the open project",
	async ({ data }) => {
		// Arrange
		const sent = arrangeUploads(succeeded("Sandbox"));
		await openShell("/projects/Sandbox");

		// Act
		dropOnWindow(data());

		// Assert
		const dialog = await screen.findByRole("dialog", {
			name: "Import networks into Sandbox",
		});
		expect(
			await within(dialog).findByRole("button", {
				name: /^Import \d+ networks?$/,
			}),
		).toBeInTheDocument();
		expect(sent).toEqual([]);
	},
);

test.each([
	{
		what: "a folder",
		data: () => drop(directory("scenarios", [fakeFile("a.nc")])),
		names: ["a"],
	},
	{
		what: "two files",
		data: () => drop(fakeFile("a.nc"), fakeFile("b.nc")),
		names: ["a", "b"],
	},
])(
	"a drop of $what on the Projects list asks for a project, then opens the review list for the one chosen",
	async ({ data, names }) => {
		// Arrange
		await openShell("/projects");

		// Act
		dropOnWindow(data());

		// Assert
		const chooser = await screen.findByRole("dialog", {
			name: "Import into which project?",
		});
		expect(
			within(chooser).getByText(
				"The files go to the import list of the project you choose.",
			),
		).toBeInTheDocument();

		// Act
		await userEvent.click(
			await within(chooser).findByRole("option", { name: "<No Project>" }),
		);
		await userEvent.click(
			await screen.findByRole("button", { name: "Import" }),
		);

		// Assert
		const dialog = await screen.findByRole("dialog", {
			name: "Import networks into <No Project>",
		});
		for (const name of names) {
			expect(
				await within(dialog).findByLabelText(
					new RegExp(`^Network name for (scenarios/)?${name}.nc$`),
				),
			).toHaveValue(name);
		}
	},
);

async function chooseProjectFor(dataTransfer: object) {
	dropOnWindow(dataTransfer);
	const chooser = await screen.findByRole("dialog", {
		name: "Import into which project?",
	});
	await within(chooser).findByRole("option", { name: "<No Project>" });
	return chooser;
}

async function warnAboutNoProject() {
	const chooser = await chooseProjectFor(drop(fakeFile("example_3.nc")));
	await userEvent.click(
		within(chooser).getByRole("option", { name: "<No Project>" }),
	);
	return screen.findByRole("dialog", { name: "Import into <No Project>?" });
}

test("the project chooser lists <No Project> after every project", async () => {
	// Arrange
	await openShell("/projects");

	// Act
	const chooser = await chooseProjectFor(drop(fakeFile("example_3.nc")));

	// Assert
	expect(
		within(chooser)
			.getAllByRole("option")
			.map((option) => option.textContent),
	).toEqual(["Sandbox", "<No Project>", "New project"]);
});

test.each<{ when: string; reserved: ReservedListing }>([
	{ when: "while its listing loads", reserved: "loading" },
	{ when: "while it holds no network", reserved: "no network" },
	{ when: "when its listing fails", reserved: "failed" },
])(
	"the project chooser leaves out <No Project> $when",
	async ({ reserved }) => {
		// Arrange
		await openShell("/projects", reserved);

		// Act
		dropOnWindow(drop(fakeFile("example_3.nc")));

		// Assert
		const chooser = await screen.findByRole("dialog", {
			name: "Import into which project?",
		});
		await within(chooser).findByRole("option", { name: "Sandbox" });
		await tick();
		expect(
			within(chooser)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["Sandbox", "New project"]);
	},
);

test("picking <No Project> warns and imports nothing yet", async () => {
	// Arrange
	const sent = arrangeUploads(succeeded("_unassigned"));
	await openShell("/projects");
	const chooser = await chooseProjectFor(drop(fakeFile("example_3.nc")));

	// Act
	await userEvent.click(
		within(chooser).getByRole("option", { name: "<No Project>" }),
	);
	await tick();

	// Assert
	const warning = await screen.findByRole("dialog", {
		name: "Import into <No Project>?",
	});
	expect(within(warning).getByRole("alert")).toHaveTextContent(
		"The imported network will not be in a project.",
	);
	expect(sent).toEqual([]);
});

test("Import on the <No Project> warning imports into <No Project>", async () => {
	// Arrange
	const sent = arrangeUploads(succeeded("_unassigned"));
	await openShell("/projects");
	const warning = await warnAboutNoProject();

	// Act
	await userEvent.click(
		within(warning).getByRole("button", { name: "Import" }),
	);
	await tick();

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.project).toBe("_unassigned");
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("Back on the <No Project> warning returns to the list, and a project picked there gets the import", async () => {
	// Arrange
	const sent = arrangeUploads(succeeded("Sandbox"));
	await openShell("/projects");
	const warning = await warnAboutNoProject();

	// Act
	await userEvent.click(within(warning).getByRole("button", { name: "Back" }));

	// Assert
	const chooser = await screen.findByRole("dialog", {
		name: "Import into which project?",
	});
	expect(sent).toEqual([]);

	// Act
	await userEvent.click(
		await within(chooser).findByRole("option", { name: "Sandbox" }),
	);
	await tick();

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.project).toBe("Sandbox");
});

test("Escape on the <No Project> warning imports nothing", async () => {
	// Arrange
	const sent = arrangeUploads(succeeded("_unassigned"));
	await openShell("/projects");
	await warnAboutNoProject();

	// Act
	await userEvent.keyboard("{Escape}");
	await tick();

	// Assert
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	expect(sent).toEqual([]);
});

const NEW_PROJECT_FROM = [
	{
		from: "the list",
		open: async () =>
			within(await chooseProjectFor(drop(fakeFile("example_3.nc")))).getByRole(
				"option",
				{ name: "New project" },
			),
	},
	{
		from: "the <No Project> warning",
		open: async () =>
			within(await warnAboutNoProject()).getByRole("button", {
				name: "New project",
			}),
	},
];

test.each(NEW_PROJECT_FROM)(
	"New project from $from creates the project and imports into it, staying on the page",
	async ({ open }) => {
		// Arrange
		const sent = arrangeUploads(succeeded("Iberia 2035"));
		const { router } = await openShell("/projects");
		let listed = [project("_unassigned"), project("Sandbox")];
		server.use(
			getListProjectsMockHandler(() => projectPage(listed)),
			getCreateProjectMockHandler(async ({ request }) => {
				const created = project(
					((await request.json()) as { name: string }).name,
				);
				listed = [...listed, created];
				return created;
			}),
		);
		await userEvent.click(await open());
		const dialog = await screen.findByRole("dialog", { name: "New project" });
		await userEvent.clear(within(dialog).getByLabelText("Name"));
		await userEvent.type(within(dialog).getByLabelText("Name"), "Iberia 2035");

		// Act
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Create project" }),
		);
		await tick();

		// Assert
		await waitFor(() => expect(sent).toHaveLength(1));
		expect(sent[0]?.project).toBe("Iberia 2035");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(router.state.location.pathname).toBe("/projects");
	},
);

const CLOSES = [
	{
		how: "Cancel",
		close: (dialog: HTMLElement) =>
			userEvent.click(within(dialog).getByRole("button", { name: "Cancel" })),
	},
	{ how: "Escape", close: () => userEvent.keyboard("{Escape}") },
];

test.each(
	NEW_PROJECT_FROM.flatMap((opened) =>
		CLOSES.map((closed) => ({ ...opened, ...closed })),
	),
)(
	"$how on New project from $from returns to the list, and a project picked there gets the import",
	async ({ open, close }) => {
		// Arrange
		const sent = arrangeUploads(succeeded("Sandbox"));
		await openShell("/projects");
		await userEvent.click(await open());
		const dialog = await screen.findByRole("dialog", { name: "New project" });

		// Act
		await close(dialog);
		await tick();

		// Assert
		const chooser = await screen.findByRole("dialog", {
			name: "Import into which project?",
		});
		expect(
			screen.queryByRole("dialog", { name: "New project" }),
		).not.toBeInTheDocument();
		expect(sent).toEqual([]);

		// Act
		await userEvent.click(
			await within(chooser).findByRole("option", { name: "Sandbox" }),
		);
		await tick();

		// Assert
		await waitFor(() => expect(sent).toHaveLength(1));
		expect(sent[0]?.project).toBe("Sandbox");
	},
);
