import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { getListNetworksQueryKey } from "#/sdk/generated/networks/networks";
import {
	getCreateNetworkMockHandler,
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import { getListFrameworksMockHandler } from "#/sdk/generated/registry/registry.msw";
import {
	framework,
	frameworkPage,
	network,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	fireEvent,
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

async function openDialog(installed = [framework("PyPSA")]) {
	server.use(
		getListFrameworksMockHandler(frameworkPage(installed)),
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getGetProjectMockHandler(project("Sandbox")),
		getListNetworkVersionsMockHandler({ items: [] }),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	await userEvent.click(
		(
			await screen.findAllByRole("button", { name: "New network" })
		)[0] as HTMLElement,
	);
	return screen.findByRole("dialog", { name: "New network" });
}

test("an unknown framework is shown on the framework field", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(networkPage([])),
		http.post("*/projects/:project/networks", () =>
			problemResponse(
				422,
				"unknown-framework",
				"No framework named 'Calliope'.",
			),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("No framework named 'Calliope'."),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Framework")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
});

test("a single installed framework is preselected", async () => {
	// Arrange
	server.use(getListNetworksMockHandler(networkPage([])));

	// Act
	const dialog = await openDialog();

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Framework")).toHaveTextContent(
			"PyPSA",
		),
	);
});

test("PyPSA is preselected among several installed frameworks", async () => {
	// Arrange
	server.use(getListNetworksMockHandler(networkPage([])));

	// Act
	const dialog = await openDialog([framework("Calliope"), framework("PyPSA")]);

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Framework")).toHaveTextContent(
			"PyPSA",
		),
	);
});

test("several installed frameworks without PyPSA are offered, and one must be chosen", async () => {
	// Arrange
	let sent: unknown;
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return network("Sandbox", "scratch", { framework: "Calliope" });
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog([
		framework("Calliope"),
		framework("OSeMOSYS"),
	]);

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("Choose a framework"),
	).toBeInTheDocument();
	expect(sent).toBeUndefined();

	// Act
	await userEvent.click(within(dialog).getByLabelText("Framework"));
	const offered = await screen.findAllByRole("option");
	await userEvent.click(screen.getByRole("option", { name: "Calliope" }));
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Create network" }),
	);

	// Assert
	expect(offered.map((option) => option.textContent)).toEqual([
		"Calliope",
		"OSeMOSYS",
	]);
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent).toEqual({ name: "scratch", framework: "Calliope" });
});

test("a taken network name is shown on the name field", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(networkPage([])),
		http.post("*/projects/:project/networks", () =>
			problemResponse(
				409,
				"network-exists",
				"A network named scratch already exists.",
			),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("A network named scratch already exists."),
	).toBeInTheDocument();
	expect(dialog).toHaveAccessibleName("New network");
	expect(within(dialog).getByLabelText("Name")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	expect(within(dialog).getByLabelText("Name")).toHaveAccessibleDescription(
		"A network named scratch already exists.",
	);
});

test("a description typed in New network is sent with the create, and the framework needs no explaining", async () => {
	// Arrange
	let sent: unknown;
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return network("Sandbox", "scratch");
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog();
	expect(
		within(dialog).queryByText("The framework the network is modelled in."),
	).not.toBeInTheDocument();

	// Act
	await typeName(dialog, "scratch");
	await userEvent.type(
		within(dialog).getByLabelText("Description"),
		"Hourly ES+PT",
	);
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Create network" }),
	);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent).toEqual({
		name: "scratch",
		framework: "PyPSA",
		description: "Hourly ES+PT",
	});
});

test("a created network is announced and opened, framework PyPSA by default", async () => {
	// Arrange
	let listed: ReturnType<typeof network>[] = [];
	let sent: unknown;
	server.use(
		getListNetworksMockHandler(() => networkPage(listed)),
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			const created = network("Sandbox", "scratch");
			listed = [created];
			return created;
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent).toEqual({ name: "scratch", framework: "PyPSA" });
	expect(
		await screen.findByRole("heading", { name: "scratch" }),
	).toBeInTheDocument();
	expect(
		within(screen.getByRole("navigation", { name: "Projects" })).getByRole(
			"link",
			{ name: "scratch" },
		),
	).toBeInTheDocument();
});

test("the dialog stays open until a create in flight settles", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getCreateNetworkMockHandler(async () => {
			await held;
			return network("Sandbox", "scratch");
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog();
	await typeName(dialog, "scratch{Enter}");
	await within(dialog).findByRole("button", { name: "Creating…" });

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

	// Assert
	expect(screen.getByRole("dialog", { name: "New network" })).toBe(dialog);
	expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
	release();
	expect(
		await screen.findByRole("heading", { name: "scratch" }),
	).toBeInTheDocument();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("after a refusal the dialog closes on Escape", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(networkPage([])),
		http.post("*/projects/:project/networks", () =>
			problemResponse(
				503,
				"storage-unavailable",
				"The warehouse is unreachable.",
			),
		),
	);
	const dialog = await openDialog();
	await typeName(dialog, "scratch{Enter}");
	await within(dialog).findByText("The warehouse is unreachable.");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
});

test("the name field suggests the next New network number in the project, whatever the case", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(
			networkPage([
				network("Sandbox", "New network"),
				network("Sandbox", "new network 4"),
				network("Sandbox", "New network draft"),
			]),
		),
	);

	// Act
	const dialog = await openDialog();

	// Assert
	expect(within(dialog).getByLabelText("Name")).toHaveValue("New network 5");
});

test("with no New network in the project the suggestion is New network 1", async () => {
	// Arrange
	server.use(getListNetworksMockHandler(networkPage([])));

	// Act
	const dialog = await openDialog();

	// Assert
	expect(within(dialog).getByLabelText("Name")).toHaveValue("New network 1");
});

test("spaces around the name are warned about and trimmed before it is sent", async () => {
	// Arrange
	let sent: unknown;
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getCreateNetworkMockHandler(async ({ request }) => {
			sent = await request.json();
			return network("Sandbox", "scratch");
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "  scratch ");

	// Assert
	expect(within(dialog).getByLabelText("Name")).toHaveAccessibleDescription(
		"The spaces at the start and end will be removed.",
	);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent).toEqual({ name: "scratch", framework: "PyPSA" });
});

test("a dialog opened before the listing loads follows it once it arrives", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getListNetworksMockHandler(async () => {
			await held;
			return networkPage([network("Sandbox", "New network 1")]);
		}),
	);
	await renderWithRouter({ initialLocation: "/projects" });
	await userEvent.click(
		await within(
			screen.getByRole("navigation", { name: "Projects" }),
		).findByRole("button", { name: "Sandbox actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "New network" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "New network",
	});

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Name")).toHaveValue("New network 2"),
	);

	// Act
	await typeName(dialog, "New network 1");
	await userEvent.tab();

	// Assert
	expect(
		within(dialog).getByText("A network named New network 1 already exists."),
	).toBeInTheDocument();
});

test("the suggested name stays as typed when the listing arrives later", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getListNetworksMockHandler(async () => {
			await held;
			return networkPage([network("Sandbox", "New network 1")]);
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects",
	});
	await userEvent.click(
		await within(
			screen.getByRole("navigation", { name: "Projects" }),
		).findByRole("button", { name: "Sandbox actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "New network" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "New network",
	});
	await typeName(dialog, "scratch");

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(
			queryClient.getQueryData(getListNetworksQueryKey("Sandbox")),
		).toBeDefined(),
	);
	expect(within(dialog).getByLabelText("Name")).toHaveValue("scratch");
});

test("a network name already in the project in any case is refused before it is sent", async () => {
	// Arrange
	let posted = false;
	server.use(
		getListNetworksMockHandler(networkPage([network("Sandbox", "scratch")])),
		http.post("*/projects/:project/networks", () => {
			posted = true;
			return HttpResponse.json(network("Sandbox", "Scratch"), {
				status: 201,
			});
		}),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "Scratch{Enter}");

	// Assert
	expect(
		await within(dialog).findByText("A network named scratch already exists."),
	).toBeInTheDocument();
	expect(posted).toBe(false);
});

async function chooseAxis(
	dialog: HTMLElement,
	mode: "None" | "Define" | "Upload CSV",
) {
	await userEvent.click(within(dialog).getByRole("tab", { name: mode }));
}

async function defineAxis(
	dialog: HTMLElement,
	{
		start,
		end,
		preset,
		every,
		unit,
	}: {
		start: string;
		end: string;
		preset?: string;
		every?: string;
		unit?: string;
	},
) {
	await chooseAxis(dialog, "Define");
	fireEvent.change(within(dialog).getByLabelText("Start"), {
		target: { value: start },
	});
	fireEvent.change(within(dialog).getByLabelText("End (inclusive)"), {
		target: { value: end },
	});
	if (preset !== undefined) {
		await userEvent.click(within(dialog).getByRole("button", { name: preset }));
	}
	if (unit !== undefined || every !== undefined) {
		await userEvent.click(
			within(dialog).getByRole("button", { name: "Custom" }),
		);
	}
	if (unit !== undefined) {
		await userEvent.click(within(dialog).getByLabelText("Unit"));
		await userEvent.click(await screen.findByRole("option", { name: unit }));
	}
	if (every !== undefined) {
		const field = within(dialog).getByLabelText("Every");
		await userEvent.clear(field);
		await userEvent.type(field, every);
	}
}

async function uploadLabels(dialog: HTMLElement, text: string) {
	await chooseAxis(dialog, "Upload CSV");
	await userEvent.upload(
		within(dialog).getByLabelText("Timestep labels"),
		new File([text], "axis.csv", { type: "text/csv" }),
	);
}

function createScratch() {
	const sent: { body?: unknown } = {};
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getCreateNetworkMockHandler(async ({ request }) => {
			sent.body = await request.json();
			return network("Sandbox", "scratch");
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	return sent;
}

async function create(dialog: HTMLElement) {
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Create network" }),
	);
}

test("hourly timesteps run from the start to the end inclusive, across a year's end, and are sent", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, {
		start: "2030-12-31T22:00",
		end: "2031-01-01T00:00",
	});

	// Assert
	expect(within(dialog).getByRole("status")).toHaveTextContent(
		"3 timesteps hourly, 2030-12-31T22:00 to 2031-01-01T00:00",
	);

	// Act
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent.body).toEqual({
		name: "scratch",
		framework: "PyPSA",
		timesteps: ["2030-12-31T22:00", "2030-12-31T23:00", "2031-01-01T00:00"],
	});
});

test("a start before the year 100 keeps its year", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, {
		start: "0099-01-01T00:00",
		end: "0099-01-01T01:00",
	});
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent.body).toEqual({
		name: "scratch",
		framework: "PyPSA",
		timesteps: ["0099-01-01T00:00", "0099-01-01T01:00"],
	});
});

test("a daily step moves a day at a time, across a month's end", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, {
		start: "2030-02-27T00:00",
		end: "2030-03-01T00:00",
		preset: "Daily",
	});
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent.body).toEqual({
		name: "scratch",
		framework: "PyPSA",
		timesteps: ["2030-02-27T00:00", "2030-02-28T00:00", "2030-03-01T00:00"],
	});
});

test("a 15-minute step makes four timesteps an hour", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, {
		start: "2030-01-01T00:00",
		end: "2030-01-01T01:00",
		every: "15",
		unit: "minutes",
	});
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent.body).toEqual({
		name: "scratch",
		framework: "PyPSA",
		timesteps: [
			"2030-01-01T00:00",
			"2030-01-01T00:15",
			"2030-01-01T00:30",
			"2030-01-01T00:45",
			"2030-01-01T01:00",
		],
	});
});

test.each([
	["spring", "2030-03-31"],
	["autumn", "2030-10-27"],
])(
	"hourly labels do not shift across the %s clock change in the browser's zone",
	async (_, day) => {
		// Arrange
		const zone = process.env.TZ;
		process.env.TZ = "Europe/London";
		try {
			const sent = createScratch();
			const dialog = await openDialog();
			await typeName(dialog, "scratch");

			// Act
			await defineAxis(dialog, { start: `${day}T00:00`, end: `${day}T03:00` });
			await create(dialog);

			// Assert
			expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
			expect(sent.body).toEqual({
				name: "scratch",
				framework: "PyPSA",
				timesteps: [
					`${day}T00:00`,
					`${day}T01:00`,
					`${day}T02:00`,
					`${day}T03:00`,
				],
			});
		} finally {
			process.env.TZ = zone;
		}
	},
);

test("an end off the step stops at the last step that fits, and says so", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, {
		start: "2030-01-01T00:00",
		end: "2030-01-01T08:00",
		unit: "hours",
		every: "3",
	});

	// Assert
	expect(within(dialog).getByRole("status")).toHaveTextContent(
		"3 timesteps every 3 hours, 2030-01-01T00:00 to 2030-01-01T06:00",
	);
	expect(
		within(dialog).getByText(
			"The end, 2030-01-01T08:00, is not on a step, so the last timestep is 2030-01-01T06:00.",
		),
	).toBeInTheDocument();

	// Act
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent.body).toEqual({
		name: "scratch",
		framework: "PyPSA",
		timesteps: ["2030-01-01T00:00", "2030-01-01T03:00", "2030-01-01T06:00"],
	});
});

test.each([
	[
		"more timesteps than the limit",
		{
			start: "2030-01-01T00:00",
			end: "2033-01-01T00:00",
			every: "15",
			unit: "minutes",
		},
		"At most 100,000 timesteps; this makes 105,217.",
	],
	[
		"an end before the start",
		{ start: "2030-01-02T00:00", end: "2030-01-01T00:00" },
		"The end is before the start.",
	],
	["no start", { start: "", end: "2030-01-01T00:00" }, "Enter the start."],
	["no end", { start: "2030-01-01T00:00", end: "" }, "Enter the end."],
	[
		"no whole number of hours per step",
		{
			start: "2030-01-01T00:00",
			end: "2030-01-02T00:00",
			unit: "hours",
			every: "1.5",
		},
		"Enter a whole number of hours of at least 1.",
	],
])(
	"a time axis with %s is refused before it is sent",
	async (_, axis, message) => {
		// Arrange
		const sent = createScratch();
		const dialog = await openDialog();
		await typeName(dialog, "scratch");

		// Act
		await defineAxis(dialog, axis);
		await create(dialog);

		// Assert
		expect(await within(dialog).findByText(message)).toBeInTheDocument();
		expect(sent.body).toBeUndefined();
	},
);

test.each([
	[
		"a monthly step lands on the 1st of each month",
		{ start: "2030-01-01T00:00", end: "2030-12-01T00:00", preset: "Monthly" },
		"12 timesteps monthly, 2030-01-01T00:00 to 2030-12-01T00:00",
		Array.from(
			{ length: 12 },
			(_, month) => `2030-${String(month + 1).padStart(2, "0")}-01T00:00`,
		),
	],
	[
		"a step of 5 years counts calendar years",
		{
			start: "2025-01-01T00:00",
			end: "2050-01-01T00:00",
			every: "5",
			unit: "years",
		},
		"6 timesteps every 5 years, 2025-01-01T00:00 to 2050-01-01T00:00",
		[
			"2025-01-01T00:00",
			"2030-01-01T00:00",
			"2035-01-01T00:00",
			"2040-01-01T00:00",
			"2045-01-01T00:00",
			"2050-01-01T00:00",
		],
	],
	[
		"a step of 6 months keeps the start's time of day",
		{
			start: "2030-01-15T12:30",
			end: "2031-07-15T12:30",
			every: "6",
			unit: "months",
		},
		"4 timesteps every 6 months, 2030-01-15T12:30 to 2031-07-15T12:30",
		[
			"2030-01-15T12:30",
			"2030-07-15T12:30",
			"2031-01-15T12:30",
			"2031-07-15T12:30",
		],
	],
	[
		"a month step from the 31st clamps to each month's last day and returns to the 31st",
		{ start: "2030-01-31T00:00", end: "2030-04-30T00:00", preset: "Monthly" },
		"4 timesteps monthly, 2030-01-31T00:00 to 2030-04-30T00:00",
		[
			"2030-01-31T00:00",
			"2030-02-28T00:00",
			"2030-03-31T00:00",
			"2030-04-30T00:00",
		],
	],
	[
		"a year step from 29 February clamps in a common year and returns in a leap year",
		{ start: "2028-02-29T00:00", end: "2032-02-29T00:00", preset: "Yearly" },
		"5 timesteps yearly, 2028-02-29T00:00 to 2032-02-29T00:00",
		[
			"2028-02-29T00:00",
			"2029-02-28T00:00",
			"2030-02-28T00:00",
			"2031-02-28T00:00",
			"2032-02-29T00:00",
		],
	],
	[
		"a month step before the year 100 keeps its year and clamps in a leap year",
		{ start: "0004-01-31T00:00", end: "0004-03-31T00:00", preset: "Monthly" },
		"3 timesteps monthly, 0004-01-31T00:00 to 0004-03-31T00:00",
		["0004-01-31T00:00", "0004-02-29T00:00", "0004-03-31T00:00"],
	],
	[
		"a step of 6 hours counts four a day",
		{
			start: "2030-01-01T00:00",
			end: "2030-01-02T00:00",
			every: "6",
			unit: "hours",
		},
		"5 timesteps every 6 hours, 2030-01-01T00:00 to 2030-01-02T00:00",
		[
			"2030-01-01T00:00",
			"2030-01-01T06:00",
			"2030-01-01T12:00",
			"2030-01-01T18:00",
			"2030-01-02T00:00",
		],
	],
	[
		"a weekly step moves 7 days at a time",
		{ start: "2030-01-01T00:00", end: "2030-01-15T00:00", preset: "Weekly" },
		"3 timesteps weekly, 2030-01-01T00:00 to 2030-01-15T00:00",
		["2030-01-01T00:00", "2030-01-08T00:00", "2030-01-15T00:00"],
	],
	[
		"a step of 10 minutes counts six an hour",
		{
			start: "2030-01-01T00:00",
			end: "2030-01-01T00:30",
			every: "10",
			unit: "minutes",
		},
		"4 timesteps every 10 minutes, 2030-01-01T00:00 to 2030-01-01T00:30",
		[
			"2030-01-01T00:00",
			"2030-01-01T00:10",
			"2030-01-01T00:20",
			"2030-01-01T00:30",
		],
	],
])("%s, and is sent", async (_, axis, summary, timesteps) => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, axis);

	// Assert
	expect(within(dialog).getByRole("status")).toHaveTextContent(summary);

	// Act
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent.body).toEqual({ name: "scratch", framework: "PyPSA", timesteps });
});

test.each([
	[
		"days",
		"2030-01-01T00:00",
		"2030-01-11T00:00",
		"2030-01-10T00:00",
		4,
		"every 3 days",
	],
	[
		"months",
		"2030-01-15T00:00",
		"2030-07-10T00:00",
		"2030-04-15T00:00",
		2,
		"quarterly",
	],
])(
	"an end off a step of 3 %s stops at the last step that fits",
	async (unit, start, end, last, count, words) => {
		// Arrange
		const dialog = await openDialog();

		// Act
		await defineAxis(dialog, { start, end, every: "3", unit });

		// Assert
		expect(within(dialog).getByRole("status")).toHaveTextContent(
			`${count} timesteps ${words}, ${start} to ${last}`,
		);
		expect(
			within(dialog).getByText(
				`The end, ${end}, is not on a step, so the last timestep is ${last}.`,
			),
		).toBeInTheDocument();
	},
);

test.each([
	["Hourly", "1", "hours", "hourly"],
	["Daily", "1", "days", "daily"],
	["Weekly", "7", "days", "weekly"],
	["Monthly", "1", "months", "monthly"],
	["Quarterly", "3", "months", "quarterly"],
	["Yearly", "1", "years", "yearly"],
])(
	"the %s preset fills every %s %s, locks them and the summary reads %s",
	async (preset, every, unit, words) => {
		// Arrange
		const dialog = await openDialog();
		await chooseAxis(dialog, "Define");

		// Act
		await userEvent.click(within(dialog).getByRole("button", { name: preset }));

		// Assert
		expect(within(dialog).getByLabelText("Every")).toHaveValue(every);
		expect(within(dialog).getByLabelText("Every")).toBeDisabled();
		expect(within(dialog).getByLabelText("Unit")).toHaveTextContent(unit);
		expect(within(dialog).getByLabelText("Unit")).toBeDisabled();
		expect(
			within(dialog)
				.getAllByRole("button", { pressed: true })
				.map((item) => item.textContent),
		).toEqual([preset]);
		expect(within(dialog).getByRole("status")).toHaveTextContent(
			new RegExp(`timesteps? ${words}, `),
		);
	},
);

test("the step is one choice of six presets or Custom, above Every, Hourly at first", async () => {
	// Arrange
	const dialog = await openDialog();

	// Act
	await chooseAxis(dialog, "Define");

	// Assert
	const step = within(dialog).getByRole("group", { name: "Step" });
	expect(
		within(step)
			.getAllByRole("button")
			.map((item) => item.textContent),
	).toEqual([
		"Hourly",
		"Daily",
		"Weekly",
		"Monthly",
		"Quarterly",
		"Yearly",
		"Custom",
	]);
	expect(within(step).getByRole("button", { name: "Hourly" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(within(dialog).getByLabelText("Every")).toBeDisabled();
	expect(
		step.compareDocumentPosition(within(dialog).getByLabelText("Every")),
	).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("Custom unlocks the step from the preset's values and keeps it while edited", async () => {
	// Arrange
	const dialog = await openDialog();
	await chooseAxis(dialog, "Define");
	await userEvent.click(within(dialog).getByRole("button", { name: "Daily" }));

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Custom" }));

	// Assert
	const field = within(dialog).getByLabelText("Every");
	expect(field).toBeEnabled();
	expect(field).toHaveValue("1");
	expect(within(dialog).getByLabelText("Unit")).toBeEnabled();
	expect(within(dialog).getByLabelText("Unit")).toHaveTextContent("days");

	// Act
	await userEvent.clear(field);
	await userEvent.type(field, "7");

	// Assert
	expect(
		within(dialog)
			.getAllByRole("button", { pressed: true })
			.map((item) => item.textContent),
	).toEqual(["Custom"]);
	expect(within(dialog).getByRole("status")).toHaveTextContent("weekly, ");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Monthly" }),
	);

	// Assert
	expect(within(dialog).getByLabelText("Every")).toBeDisabled();
	expect(within(dialog).getByRole("status")).toHaveTextContent("monthly, ");
});

test("selecting the pressed step again keeps it selected", async () => {
	// Arrange
	const dialog = await openDialog();
	await chooseAxis(dialog, "Define");

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Hourly" }));

	// Assert
	expect(
		within(dialog).getByRole("button", { name: "Hourly" }),
	).toHaveAttribute("aria-pressed", "true");
});

test.each(["7", "60", "2"])(
	"a step of %s minutes is refused on the field, not sent",
	async (every) => {
		// Arrange
		const sent = createScratch();
		const dialog = await openDialog();
		await typeName(dialog, "scratch");

		// Act
		await defineAxis(dialog, {
			start: "2030-01-01T00:00",
			end: "2030-01-02T00:00",
			unit: "minutes",
			every,
		});
		await create(dialog);

		// Assert
		expect(
			await within(dialog).findByText("Enter 1, 5, 10, 15, 20 or 30 minutes."),
		).toBeInTheDocument();
		expect(within(dialog).getByLabelText("Every")).toHaveAttribute(
			"aria-invalid",
			"true",
		);
		expect(sent.body).toBeUndefined();
	},
);

test("a month step past the limit is refused before it is sent", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, {
		start: "0001-01-01T00:00",
		end: "9999-01-01T00:00",
		preset: "Monthly",
	});
	await create(dialog);

	// Assert
	expect(
		await within(dialog).findByText(
			"At most 100,000 timesteps; this makes 119,977.",
		),
	).toBeInTheDocument();
	expect(sent.body).toBeUndefined();
});

test("None sends no time axis, even after one was defined", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");
	await defineAxis(dialog, {
		start: "2030-01-02T00:00",
		end: "2030-01-01T00:00",
	});

	// Act
	await chooseAxis(dialog, "None");
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent.body).toEqual({ name: "scratch", framework: "PyPSA" });
});

test("a refused time axis is shown on the end field", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler(networkPage([])),
		http.post("*/projects/:project/networks", () =>
			problemResponse(422, "validation-failed", "the request is not valid", {
				errors: [
					{ location: "body.timesteps", message: "timesteps must be distinct" },
				],
			}),
		),
	);
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, {
		start: "2030-01-01T00:00",
		end: "2030-01-01T01:00",
	});
	await create(dialog);

	// Assert
	expect(
		await within(dialog).findByText("timesteps must be distinct"),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("End (inclusive)")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
});

test("a CSV of labels is previewed and sent as the time axis", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await uploadLabels(
		dialog,
		"timestep\nwinter peak\nwinter night\nspring day\nsummer peak\nautumn day\n",
	);

	// Assert
	expect(await within(dialog).findByRole("status")).toHaveTextContent(
		"5 timesteps · header “timestep” skipped · no repeats",
	);
	expect(within(dialog).getByRole("list", { name: "First" })).toHaveTextContent(
		"1winter peak2winter night3spring day",
	);
	expect(within(dialog).getByRole("list", { name: "Last" })).toHaveTextContent(
		"3spring day4summer peak5autumn day",
	);

	// Act
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent.body).toEqual({
		name: "scratch",
		framework: "PyPSA",
		timesteps: [
			"winter peak",
			"winter night",
			"spring day",
			"summer peak",
			"autumn day",
		],
	});
});

test.each([
	[
		"a repeated label",
		"timestep\n2030-01-01T00:00\n2030-01-01T01:00\n2030-01-01T00:00\n",
		"Row 4 repeats 2030-01-01T00:00 from row 2.",
	],
	[
		"an empty label",
		"timestep\n2030-01-01T00:00\n\n2030-01-01T02:00\n",
		"Row 3 has no label.",
	],
	[
		"more labels than the limit",
		`timestep\n${Array.from({ length: 100_001 }, (_, i) => `t${i}`).join("\n")}`,
		"At most 100,000 timesteps; the file has 100,001.",
	],
])("a CSV with %s is refused before it is sent", async (_, text, message) => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await uploadLabels(dialog, text);

	// Assert
	expect(await within(dialog).findByText(message)).toBeInTheDocument();

	// Act
	await create(dialog);

	// Assert
	expect(within(dialog).getByText(message)).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Timestep labels")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	expect(sent.body).toBeUndefined();
});

test("Upload CSV with no file chosen is refused before it is sent", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await chooseAxis(dialog, "Upload CSV");
	await create(dialog);

	// Assert
	expect(
		await within(dialog).findByText("Choose a CSV file of timestep labels."),
	).toBeInTheDocument();
	expect(sent.body).toBeUndefined();
});

test("Upload CSV states how many rows a file may hold", async () => {
	// Arrange
	const dialog = await openDialog();

	// Act
	await chooseAxis(dialog, "Upload CSV");

	// Assert
	expect(within(dialog).getByText("Up to 100,000 rows")).toBeVisible();
});

const WIDE_AXIS =
	"id,timestep,load,wind,note\n1,winter peak,5,6,a\n2,winter night,4,,b\n3,spring day,3,2,\n";

const columnHeader = (dialog: HTMLElement, column: number) =>
	within(within(dialog).getByRole("table", { name: "File columns" })).getByRole(
		"button",
		{ name: new RegExp(`^Column ${column}\\b`) },
	);

test("a CSV of several columns previews its first rows and reads the timestep column clicked", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");
	await uploadLabels(dialog, WIDE_AXIS);
	const table = await within(dialog).findByRole("table", {
		name: "File columns",
	});
	expect(
		within(table)
			.getAllByRole("row")
			.map((row) => row.textContent),
	).toEqual([
		"Column 1TimestepColumn 2Column 3Column 4Column 5",
		"idtimesteploadwindnote",
		"1winter peak56a",
		"2winter night4b",
		"3spring day32",
	]);
	expect(columnHeader(dialog, 1)).toHaveAccessibleName("Column 1: Timestep");

	// Act
	await userEvent.click(columnHeader(dialog, 2));

	// Assert
	expect(columnHeader(dialog, 2)).toHaveAccessibleName("Column 2: Timestep");
	expect(columnHeader(dialog, 1)).toHaveAccessibleName("Column 1");
	expect(await within(dialog).findByRole("status")).toHaveTextContent(
		"3 timesteps · header “timestep” skipped · no repeats",
	);

	// Act
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent.body).toMatchObject({
		timesteps: ["winter peak", "winter night", "spring day"],
	});
});

test("a row is refused by its number in the timestep column clicked, whatever the other columns hold", async () => {
	// Arrange
	createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");
	await uploadLabels(dialog, "id,timestep,load\n1,t0,5\n2,t1\n3,,7\n4,t3,8\n");
	await within(dialog).findByRole("table", { name: "File columns" });

	// Act
	await userEvent.click(columnHeader(dialog, 2));

	// Assert
	expect(
		await within(dialog).findByText("Row 4 has no label."),
	).toBeInTheDocument();
});

test("another file resets the timestep column to the first, and a one-column file shows no preview", async () => {
	// Arrange
	createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");
	await uploadLabels(dialog, WIDE_AXIS);
	await within(dialog).findByRole("table", { name: "File columns" });
	await userEvent.click(columnHeader(dialog, 2));

	// Act
	await userEvent.upload(
		within(dialog).getByLabelText("Timestep labels"),
		new File([WIDE_AXIS.replace("winter", "autumn")], "other.csv", {
			type: "text/csv",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(columnHeader(dialog, 1)).toHaveAccessibleName("Column 1: Timestep"),
	);
	expect(columnHeader(dialog, 2)).toHaveAccessibleName("Column 2");

	// Act
	await userEvent.upload(
		within(dialog).getByLabelText("Timestep labels"),
		new File(["timestep\nt0\nt1\n"], "one.csv", { type: "text/csv" }),
	);

	// Assert
	expect(await within(dialog).findByRole("status")).toHaveTextContent(
		"2 timesteps",
	);
	expect(
		within(dialog).queryByRole("table", { name: "File columns" }),
	).not.toBeInTheDocument();
});

test("a created network sends network_created once, with its framework and no name", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getCreateNetworkMockHandler(network("Sandbox", "scratch")),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	await screen.findByText("Created scratch.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("network_created", {
		framework: "pypsa",
	});
});

test("a refused create sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getListNetworksMockHandler(networkPage([])),
		http.post("*/projects/:project/networks", () =>
			problemResponse(409, "network-exists", "scratch exists."),
		),
	);
	const dialog = await openDialog();

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	await within(dialog).findByText("scratch exists.");
	expect(track).not.toHaveBeenCalled();
});
