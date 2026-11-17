import { getListNetworksQueryKey } from "@tz-ps-composer/sdk/generated/networks/networks";
import {
	getCreateNetworkMockHandler,
	getGetNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getListFrameworksMockHandler } from "@tz-ps-composer/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { tree } from "#/test/explorer";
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

test("creating a network raises its project's count in the rail", async () => {
	// Arrange
	let created = false;
	server.use(
		getListNetworksMockHandler(networkPage([])),
		getCreateNetworkMockHandler(() => {
			created = true;
			return network("Sandbox", "scratch");
		}),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openDialog();
	server.use(
		getListProjectsMockHandler(() =>
			projectPage([
				project("_unassigned"),
				project("Sandbox", { network_count: created ? 1 : 0 }),
			]),
		),
	);

	// Act
	await typeName(dialog, "scratch{Enter}");

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	const sandbox = within(
		(await tree().findByRole("link", { name: "Sandbox" })).closest(
			"li",
		) as HTMLElement,
	);
	expect(
		await sandbox.findByText(
			(_, element) =>
				element?.textContent === "1 network" &&
				element.firstChild?.nodeType === Node.TEXT_NODE,
		),
	).toBeInTheDocument();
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

async function pick(dialog: HTMLElement, field: string, option: string) {
	await userEvent.click(within(dialog).getByLabelText(field));
	await userEvent.click(await screen.findByRole("option", { name: option }));
}

async function typeInto(dialog: HTMLElement, field: string, text: string) {
	const input = within(dialog).getByLabelText(field);
	await userEvent.clear(input);
	if (text !== "") {
		await userEvent.type(input, text);
	}
}

interface Axis {
	start: string;
	length?: [string, string];
	until?: string;
	step?: string;
	every?: string;
	unit?: string;
}

async function defineAxis(
	dialog: HTMLElement,
	{ start, length, until, step, every, unit }: Axis,
) {
	await chooseAxis(dialog, "Define");
	if (step !== undefined) {
		await pick(dialog, "Step", step);
	}
	if (unit !== undefined || every !== undefined) {
		await pick(dialog, "Step", "Custom");
	}
	if (unit !== undefined) {
		await pick(dialog, "Every unit", unit);
	}
	if (every !== undefined) {
		if (unit === "minutes") {
			await pick(dialog, "Every", every);
		} else {
			await typeInto(dialog, "Every", every);
		}
	}
	fireEvent.change(within(dialog).getByLabelText("Starts"), {
		target: { value: start },
	});
	if (until !== undefined) {
		await pick(dialog, "A length or an end date", "until");
		fireEvent.change(within(dialog).getByLabelText("End date"), {
			target: { value: until },
		});
	}
	if (length !== undefined) {
		await typeInto(dialog, "Length", length[0]);
		await pick(dialog, "Length unit", length[1]);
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

function sentTimesteps(sent: { body?: unknown }): string[] {
	return (sent.body as { timesteps: string[] }).timesteps;
}

test("an hourly axis for a year is labelled in simplified ISO, summarised and sent", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, {
		start: "2027-01-01T00:00",
		length: ["1", "year"],
	});

	// Assert
	expect(within(dialog).getByRole("status")).toHaveTextContent(
		"8,760 steps · 2027-01-01 00:00 to 2027-12-31 23:00",
	);

	// Act
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	const timesteps = sentTimesteps(sent);
	expect(timesteps).toHaveLength(8760);
	expect(timesteps.slice(0, 2)).toEqual([
		"2027-01-01 00:00",
		"2027-01-01 01:00",
	]);
	expect(timesteps.at(-1)).toBe("2027-12-31 23:00");
}, 15_000);

test("Define opens on an hourly step for one year, its rows reading Starts and Step", async () => {
	// Arrange
	const dialog = await openDialog();

	// Act
	await chooseAxis(dialog, "Define");

	// Assert
	expect(within(dialog).getByLabelText("Starts")).toHaveAttribute(
		"type",
		"datetime-local",
	);
	expect(
		within(dialog).getByLabelText("A length or an end date"),
	).toHaveTextContent("for");
	expect(within(dialog).getByLabelText("Length")).toHaveValue("1");
	expect(within(dialog).getByLabelText("Length unit")).toHaveTextContent(
		"year",
	);
	expect(within(dialog).getByLabelText("Step")).toHaveTextContent("Hourly");
	expect(within(dialog).queryByLabelText("Every")).toBeNull();
	expect(within(dialog).getByRole("status")).toHaveTextContent(
		/^8,76[08] steps · \d{4}-01-01 00:00 to \d{4}-12-31 23:00$/,
	);

	// Act
	await userEvent.click(within(dialog).getByLabelText("Step"));

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((option) => option.textContent),
	).toEqual([
		"Hourly",
		"Daily",
		"Weekly",
		"Monthly",
		"Quarterly",
		"Yearly",
		"Custom",
	]);
}, 15_000);

test("a start before the year 100 keeps its year", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, { start: "0099-01-01T00:00", length: ["1", "day"] });
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sentTimesteps(sent).slice(0, 2)).toEqual([
		"0099-01-01 00:00",
		"0099-01-01 01:00",
	]);
	expect(sentTimesteps(sent).at(-1)).toBe("0099-01-01 23:00");
}, 15_000);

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
			await defineAxis(dialog, { start: `${day}T00:00`, length: ["1", "day"] });
			await create(dialog);

			// Assert
			expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
			expect(sentTimesteps(sent).slice(0, 4)).toEqual([
				`${day} 00:00`,
				`${day} 01:00`,
				`${day} 02:00`,
				`${day} 03:00`,
			]);
			expect(sentTimesteps(sent)).toHaveLength(24);
		} finally {
			process.env.TZ = zone;
		}
	},
	15_000,
);

test.each<[string, Axis, string, string[]]>([
	[
		"a daily step moves a day at a time, across a month's end",
		{ start: "2030-02-27", length: ["3", "days"], step: "Daily" },
		"3 steps · 2030-02-27 00:00 to 2030-03-01 00:00",
		["2030-02-27 00:00", "2030-02-28 00:00", "2030-03-01 00:00"],
	],
	[
		"a monthly step for a year lands on the 1st of each month",
		{ start: "2030-01-01", length: ["1", "year"], step: "Monthly" },
		"12 steps · 2030-01-01 00:00 to 2030-12-01 00:00",
		Array.from(
			{ length: 12 },
			(_, month) => `2030-${String(month + 1).padStart(2, "0")}-01 00:00`,
		),
	],
	[
		"a step of 5 years counts calendar years",
		{ start: "2025-01-01", length: ["26", "years"], every: "5", unit: "years" },
		"6 steps · 2025-01-01 00:00 to 2050-01-01 00:00",
		[
			"2025-01-01 00:00",
			"2030-01-01 00:00",
			"2035-01-01 00:00",
			"2040-01-01 00:00",
			"2045-01-01 00:00",
			"2050-01-01 00:00",
		],
	],
	[
		"a month step from the 31st clamps to each month's last day and returns to the 31st",
		{ start: "2030-01-31", length: ["4", "months"], step: "Monthly" },
		"4 steps · 2030-01-31 00:00 to 2030-04-30 00:00",
		[
			"2030-01-31 00:00",
			"2030-02-28 00:00",
			"2030-03-31 00:00",
			"2030-04-30 00:00",
		],
	],
	[
		"a year step from 29 February clamps in a common year and returns in a leap year",
		{ start: "2028-02-29", length: ["5", "years"], step: "Yearly" },
		"5 steps · 2028-02-29 00:00 to 2032-02-29 00:00",
		[
			"2028-02-29 00:00",
			"2029-02-28 00:00",
			"2030-02-28 00:00",
			"2031-02-28 00:00",
			"2032-02-29 00:00",
		],
	],
	[
		"a month step before the year 100 keeps its year and clamps in a leap year",
		{ start: "0004-01-31", length: ["3", "months"], step: "Monthly" },
		"3 steps · 0004-01-31 00:00 to 0004-03-31 00:00",
		["0004-01-31 00:00", "0004-02-29 00:00", "0004-03-31 00:00"],
	],
	[
		"a step of 6 hours counts four a day, across a year's end",
		{
			start: "2030-12-31T12:00",
			length: ["1", "day"],
			every: "6",
			unit: "hours",
		},
		"4 steps · 2030-12-31 12:00 to 2031-01-01 06:00",
		[
			"2030-12-31 12:00",
			"2030-12-31 18:00",
			"2031-01-01 00:00",
			"2031-01-01 06:00",
		],
	],
	[
		"a weekly step moves 7 days at a time",
		{ start: "2030-01-01", length: ["3", "weeks"], step: "Weekly" },
		"3 steps · 2030-01-01 00:00 to 2030-01-15 00:00",
		["2030-01-01 00:00", "2030-01-08 00:00", "2030-01-15 00:00"],
	],
	[
		"a quarterly step until a date ends on the last step before the day ends",
		{ start: "2030-01-15", until: "2030-07-10", step: "Quarterly" },
		"2 steps · 2030-01-15 00:00 to 2030-04-15 00:00",
		["2030-01-15 00:00", "2030-04-15 00:00"],
	],
	[
		"an hourly step until a time ends on the step at that time",
		{ start: "2030-01-01T21:00", until: "2030-01-01T23:00" },
		"3 steps · 2030-01-01 21:00 to 2030-01-01 23:00",
		["2030-01-01 21:00", "2030-01-01 22:00", "2030-01-01 23:00"],
	],
	[
		"a step of 10 minutes counts six an hour",
		{
			start: "2030-01-01T23:00",
			until: "2030-01-01T23:55",
			every: "10",
			unit: "minutes",
		},
		"6 steps · 2030-01-01 23:00 to 2030-01-01 23:50",
		[
			"2030-01-01 23:00",
			"2030-01-01 23:10",
			"2030-01-01 23:20",
			"2030-01-01 23:30",
			"2030-01-01 23:40",
			"2030-01-01 23:50",
		],
	],
])(
	"%s, and is sent",
	async (_, axis, summary, timesteps) => {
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
		expect(sent.body).toEqual({
			name: "scratch",
			framework: "PyPSA",
			timesteps,
		});
	},
	15_000,
);

test.each([
	["Monthly", "2030-01-31", "Months without day 31 use their last day."],
	["Yearly", "2028-02-29", "Months without day 29 use their last day."],
])(
	"a %s step from day 29 to 31 says shorter months use their last day",
	async (step, start, note) => {
		// Arrange
		const dialog = await openDialog();

		// Act
		await defineAxis(dialog, { start, length: ["2", "years"], step });

		// Assert
		expect(within(dialog).getByRole("status")).toHaveTextContent(note);
	},
	15_000,
);

test("a daily step from the 31st says nothing of month ends", async () => {
	// Arrange
	const dialog = await openDialog();

	// Act
	await defineAxis(dialog, {
		start: "2030-01-31",
		length: ["2", "months"],
		step: "Daily",
	});

	// Assert
	expect(within(dialog).getByRole("status")).not.toHaveTextContent(
		"Months without",
	);
}, 15_000);

test("an axis over the limit is summarised in the destructive colour, marked on its length and not sent", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, {
		start: "2027-01-01T00:00",
		length: ["2", "years"],
		every: "5",
		unit: "minutes",
	});
	await create(dialog);

	// Assert
	const status = within(dialog).getByRole("status");
	expect(status).toHaveTextContent("210,528 steps · over the 100,000 limit");
	expect(status.firstElementChild).toHaveClass("text-destructive");
	expect(within(dialog).getByLabelText("Length")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	expect(sent.body).toBeUndefined();
}, 15_000);

test("a month step until a date past the limit is marked on the end date", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");

	// Act
	await defineAxis(dialog, {
		start: "0001-01-01",
		until: "9999-01-01",
		step: "Monthly",
	});
	await create(dialog);

	// Assert
	expect(within(dialog).getByRole("status")).toHaveTextContent(
		"119,977 steps · over the 100,000 limit",
	);
	expect(within(dialog).getByLabelText("End date")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	expect(sent.body).toBeUndefined();
}, 15_000);

test.each<[string, Axis, string, string]>([
	[
		"an end date before the start",
		{ start: "2030-01-02T00:00", until: "2030-01-01T23:00" },
		"End date",
		"The end date is before the start.",
	],
	["no start", { start: "" }, "Starts", "Enter the start."],
	[
		"no end date",
		{ start: "2030-01-01T00:00", until: "" },
		"End date",
		"Enter the end date.",
	],
	[
		"a length of 0",
		{ start: "2030-01-01T00:00", length: ["0", "days"] },
		"Length",
		"Enter a whole number of at least 1.",
	],
	[
		"no whole number of hours per step",
		{ start: "2030-01-01T00:00", every: "1.5", unit: "hours" },
		"Every",
		"Enter a whole number of hours of at least 1.",
	],
])(
	"a time axis with %s is refused on its control before it is sent",
	async (_, axis, control, message) => {
		// Arrange
		const sent = createScratch();
		const dialog = await openDialog();
		await typeName(dialog, "scratch");

		// Act
		await defineAxis(dialog, axis);
		await create(dialog);

		// Assert
		await waitFor(() =>
			expect(within(dialog).getByLabelText(control)).toHaveAttribute(
				"aria-invalid",
				"true",
			),
		);
		expect(within(dialog).getByLabelText(control)).toHaveAccessibleDescription(
			message,
		);
		expect(within(dialog).queryByRole("status")).toBeNull();
		expect(sent.body).toBeUndefined();
	},
	15_000,
);

test("the end date takes a time when the start does, and keeps its day across a step change", async () => {
	// Arrange
	const dialog = await openDialog();
	await chooseAxis(dialog, "Define");
	await pick(dialog, "A length or an end date", "until");
	const end = () => within(dialog).getByLabelText("End date");

	// Assert
	expect(within(dialog).getByLabelText("Starts")).toHaveAttribute(
		"type",
		"datetime-local",
	);
	expect(end()).toHaveAttribute("type", "datetime-local");
	expect((end() as HTMLInputElement).value).toMatch(/^\d{4}-12-31T23:00$/);

	// Act
	await pick(dialog, "Step", "Daily");

	// Assert
	expect(end()).toHaveAttribute("type", "date");
	expect((end() as HTMLInputElement).value).toMatch(/^\d{4}-12-31$/);

	// Act
	await pick(dialog, "Step", "Custom");
	await pick(dialog, "Every unit", "minutes");

	// Assert
	expect(end()).toHaveAttribute("type", "datetime-local");
	expect((end() as HTMLInputElement).value).toMatch(/^\d{4}-12-31T23:59$/);
}, 15_000);

test("until shows an end date on the same row, and for brings back the unit chosen before", async () => {
	// Arrange
	const dialog = await openDialog();
	await chooseAxis(dialog, "Define");
	await typeInto(dialog, "Length", "2");
	await pick(dialog, "Length unit", "weeks");
	const row = within(dialog).getByLabelText("Starts").closest("div.flex");

	// Act
	await pick(dialog, "A length or an end date", "until");

	// Assert
	expect(within(dialog).queryByLabelText("Length")).toBeNull();
	expect(within(dialog).queryByLabelText("Length unit")).toBeNull();
	expect(row).toContainElement(within(dialog).getByLabelText("End date"));

	// Act
	await pick(dialog, "A length or an end date", "for");

	// Assert
	expect(within(dialog).getByLabelText("Length")).toHaveValue("2");
	expect(within(dialog).getByLabelText("Length unit")).toHaveTextContent(
		"weeks",
	);
}, 15_000);

async function lengthUnitOptions(dialog: HTMLElement) {
	await userEvent.click(within(dialog).getByLabelText("Length unit"));
	const names = (await screen.findAllByRole("option")).map(
		(option) => option.textContent,
	);
	await userEvent.keyboard("{Escape}");
	return names;
}

test("a sub-day step offers hours as a length, and 1 hour is 1 step", async () => {
	// Arrange
	const dialog = await openDialog();
	await chooseAxis(dialog, "Define");

	// Act
	await typeInto(dialog, "Length", "1");
	await pick(dialog, "Length unit", "hour");

	// Assert
	expect(within(dialog).getByLabelText("Step")).toHaveTextContent("Hourly");
	expect(within(dialog).getByRole("status")).toHaveTextContent(
		/^1 step · \d{4}-01-01 00:00$/,
	);
	expect(await lengthUnitOptions(dialog)).toEqual([
		"hour",
		"day",
		"week",
		"month",
		"year",
	]);
}, 15_000);

test("Custom stays in the Step list whatever the length", async () => {
	// Arrange
	const dialog = await openDialog();
	await chooseAxis(dialog, "Define");
	await typeInto(dialog, "Length", "1");
	await pick(dialog, "Length unit", "hour");

	// Act
	await userEvent.click(within(dialog).getByLabelText("Step"));

	// Assert
	const custom = await screen.findByRole("option", { name: "Custom" });
	expect(custom).not.toHaveAttribute("aria-disabled", "true");
	await userEvent.click(custom);
	expect(within(dialog).getByLabelText("Every")).toBeInTheDocument();
}, 15_000);

test("minutes are offered as a length only for a minute step, and 2 hours every 15 minutes is 8 steps", async () => {
	// Arrange
	const dialog = await openDialog();
	await chooseAxis(dialog, "Define");
	await typeInto(dialog, "Length", "2");

	// Assert
	expect(await lengthUnitOptions(dialog)).toEqual([
		"hours",
		"days",
		"weeks",
		"months",
		"years",
	]);

	// Act
	await pick(dialog, "Step", "Custom");
	await pick(dialog, "Every unit", "minutes");
	await pick(dialog, "Every", "15");

	// Assert
	expect(await lengthUnitOptions(dialog)).toEqual([
		"minutes",
		"hours",
		"days",
		"weeks",
		"months",
		"years",
	]);

	// Act
	await pick(dialog, "Length unit", "hours");

	// Assert
	expect(within(dialog).getByRole("status")).toHaveTextContent(/^8 steps · /);

	// Act
	await pick(dialog, "Every unit", "days");

	// Assert
	expect(await lengthUnitOptions(dialog)).toEqual([
		"days",
		"weeks",
		"months",
		"years",
	]);
}, 15_000);

test("a length unit the step no longer allows falls back to days", async () => {
	// Arrange
	const dialog = await openDialog();
	await chooseAxis(dialog, "Define");
	await typeInto(dialog, "Length", "3");
	await pick(dialog, "Length unit", "hours");

	// Act
	await pick(dialog, "Step", "Daily");

	// Assert
	expect(within(dialog).getByLabelText("Length unit")).toHaveTextContent(
		"days",
	);
	expect(within(dialog).getByRole("status")).toHaveTextContent(/^3 steps · /);
}, 15_000);

test("the start takes a time only while the step is under a day", async () => {
	// Arrange
	const dialog = await openDialog();
	await chooseAxis(dialog, "Define");
	fireEvent.change(within(dialog).getByLabelText("Starts"), {
		target: { value: "2030-05-06T07:00" },
	});

	// Act
	await pick(dialog, "Step", "Daily");

	// Assert
	expect(within(dialog).getByLabelText("Starts")).toHaveAttribute(
		"type",
		"date",
	);
	expect(within(dialog).getByLabelText("Starts")).toHaveValue("2030-05-06");

	// Act
	await pick(dialog, "Step", "Custom");
	await pick(dialog, "Every unit", "minutes");

	// Assert
	expect(within(dialog).getByLabelText("Starts")).toHaveAttribute(
		"type",
		"datetime-local",
	);
}, 15_000);

test.each<[string, (dialog: HTMLElement) => Promise<void>]>([
	["a preset", (dialog) => pick(dialog, "Step", "Daily")],
	[
		"a custom unit",
		async (dialog) => {
			await pick(dialog, "Step", "Custom");
			await pick(dialog, "Every unit", "days");
		},
	],
])(
	"moving from an hourly step to a date-only step by %s starts the axis at midnight",
	async (_, change) => {
		// Arrange
		const dialog = await openDialog();
		await chooseAxis(dialog, "Define");
		fireEvent.change(within(dialog).getByLabelText("Starts"), {
			target: { value: "2030-05-06T07:00" },
		});

		// Act
		await change(dialog);

		// Assert
		expect(within(dialog).getByRole("status")).toHaveTextContent(
			"365 steps · 2030-05-06 00:00 to 2031-05-05 00:00",
		);
	},
	15_000,
);

test.each<[string, Axis, string]>([
	[
		"a monthly axis that runs into year 10000",
		{ start: "9999-06-01", length: ["1", "year"], step: "Monthly" },
		"The axis would pass the year 9999.",
	],
	[
		"a length of 999999999 years",
		{ start: "2030-01-01T00:00", length: ["999999999", "years"] },
		"The axis would pass the year 9999.",
	],
])(
	"a time axis with %s is refused on the length before it is sent",
	async (_, axis, message) => {
		// Arrange
		const sent = createScratch();
		const dialog = await openDialog();
		await typeName(dialog, "scratch");

		// Act
		await defineAxis(dialog, axis);
		await create(dialog);

		// Assert
		await waitFor(() =>
			expect(within(dialog).getByLabelText("Length")).toHaveAttribute(
				"aria-invalid",
				"true",
			),
		);
		expect(within(dialog).getByLabelText("Length")).toHaveAccessibleDescription(
			message,
		);
		expect(within(dialog).queryByRole("status")).toBeNull();
		expect(sent.body).toBeUndefined();
	},
	15_000,
);

test("a monthly axis whose stop is in year 10000 but whose last step is in 9999 is accepted", async () => {
	// Arrange
	const dialog = await openDialog();

	// Act
	await defineAxis(dialog, {
		start: "9999-01-01",
		length: ["1", "year"],
		step: "Monthly",
	});

	// Assert
	expect(within(dialog).getByRole("status")).toHaveTextContent(
		"12 steps · 9999-01-01 00:00 to 9999-12-01 00:00",
	);
}, 15_000);

test("Custom starts from the preset's step and offers minutes only as 1, 5, 10, 15, 20 or 30", async () => {
	// Arrange
	const dialog = await openDialog();
	await chooseAxis(dialog, "Define");
	await pick(dialog, "Step", "Daily");

	// Act
	await pick(dialog, "Step", "Custom");

	// Assert
	expect(within(dialog).getByLabelText("Every")).toHaveValue("1");
	expect(within(dialog).getByLabelText("Every unit")).toHaveTextContent("days");

	// Act
	await typeInto(dialog, "Every", "7");
	await pick(dialog, "Every unit", "minutes");

	// Assert
	expect(within(dialog).getByLabelText("Every")).toHaveTextContent("15");

	// Act
	await userEvent.click(within(dialog).getByLabelText("Every"));

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((option) => option.textContent),
	).toEqual(["1", "5", "10", "15", "20", "30"]);
}, 15_000);

test("None says there is no time axis yet, and sends none even after one was defined", async () => {
	// Arrange
	const sent = createScratch();
	const dialog = await openDialog();
	await typeName(dialog, "scratch");
	await defineAxis(dialog, {
		start: "2030-01-02T00:00",
		until: "2030-01-01T23:00",
	});

	// Act
	await chooseAxis(dialog, "None");

	// Assert
	expect(
		within(dialog).getByText("No time axis for now. You can add one later."),
	).toBeVisible();

	// Act
	await create(dialog);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
	expect(sent.body).toEqual({ name: "scratch", framework: "PyPSA" });
}, 15_000);

test("a refused time axis is shown on the start", async () => {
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
	await defineAxis(dialog, { start: "2030-01-01T00:00", length: ["1", "day"] });
	await create(dialog);

	// Assert
	await waitFor(() =>
		expect(within(dialog).getByLabelText("Starts")).toHaveAccessibleDescription(
			"timesteps must be distinct",
		),
	);
	expect(within(dialog).getByLabelText("Starts")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
}, 15_000);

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

test("the dialog's fields scroll within it while its buttons stay out of the scrolling part", async () => {
	// Arrange
	server.use(getListNetworksMockHandler(networkPage([])));

	// Act
	const dialog = await openDialog();

	// Assert
	const body = within(dialog)
		.getByLabelText("Name")
		.closest(".overflow-y-auto");
	expect(body).not.toBeNull();
	expect(dialog.className).toContain("max-h-[calc(100dvh-2rem)]");
	for (const name of ["Cancel", "Create network"]) {
		const button = within(dialog).getByRole("button", { name });
		expect(body).not.toContainElement(button);
	}
});
