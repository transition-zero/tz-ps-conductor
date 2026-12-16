import { onlineManager } from "@tanstack/react-query";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListFrameworkSolveOptionsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { capabilities, server, solverOption } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { WELCOME_SEEN_KEY } from "./constants";
import type {
	DesktopWelcome,
	GurobiInstall,
	GurobiProgress,
	WelcomeApply,
	WelcomeChoices,
} from "./desktop-bridge";

vi.unmock("@/features/welcome/welcome-dialog");

const SAVED: WelcomeChoices = {
	shown: false,
	folder: "~/tz-ps-conductor",
	defaultFolder: "~/tz-ps-conductor",
	folderChanged: false,
	gurobi: "available",
	aiClients: false,
	aiClientsSaved: false,
	mcpUrl: "http://127.0.0.1:8080/api/mcp",
	changes: [],
};

afterEach(() => {
	delete window.desktop;
});

function inDesktopApp(
	over: Partial<Omit<WelcomeChoices, "shown">> = {},
	{
		folder = "~/Documents/Conductor",
		gurobi = () => Promise.resolve({ outcome: "installed" }),
		apply = { outcome: "applied" },
		shown = false,
	}: {
		folder?: string;
		gurobi?: () => Promise<GurobiInstall>;
		apply?: WelcomeApply;
		shown?: boolean;
	} = {},
) {
	let view: WelcomeChoices = { ...SAVED, ...over };
	let progress: (progress: GurobiProgress, licenceFile?: string) => void =
		() => {};
	const change = (next: Partial<WelcomeChoices>, label: string) => {
		view = { ...view, ...next, changes: [...view.changes, label] };
	};
	const welcome: DesktopWelcome = {
		view: vi.fn(() => Promise.resolve(shown ? { shown: true as const } : view)),
		chooseFolder: vi.fn(async (useDefault?: boolean) => {
			const next = useDefault ? view.defaultFolder : folder;
			const folderChanged = next !== (over.folder ?? SAVED.folder);
			view = {
				...view,
				folder: next,
				folderChanged,
				changes: [
					...view.changes.filter((label) => !label.startsWith("Data folder")),
					...(folderChanged ? [`Data folder: ${next}`] : []),
				],
			};
		}),
		addGurobi: vi.fn(async () => {
			const result = await gurobi();
			if (result.outcome === "installed") {
				change({ gurobi: "ready" }, "Gurobi: added");
			}
			return result;
		}),
		cancelGurobi: vi.fn(() => Promise.resolve()),
		onGurobiProgress: (listener) => {
			progress = listener;
			return () => {};
		},
		set: vi.fn(async ({ aiClients, usageData }) => {
			if (aiClients !== undefined) {
				change({ aiClients }, `AI agents: ${aiClients ? "on" : "off"}`);
			}
			if (usageData !== undefined) {
				view = { ...view, usageData };
			}
		}),
		apply: vi.fn(() => Promise.resolve(apply)),
		dismiss: vi.fn(() => Promise.resolve()),
	};
	window.desktop = { welcome };
	return {
		welcome,
		progress: (shown: GurobiProgress, licenceFile?: string) =>
			act(() => progress(shown, licenceFile)),
	};
}

async function openWelcome(initialLocation = "/") {
	const rendered = await renderWithRouter({ initialLocation });
	const dialog = await screen.findByRole("dialog", {
		name: "Welcome to Conductor",
	});
	return { ...rendered, dialog };
}

async function goToStep(
	name: string,
	user: ReturnType<typeof userEvent.setup> = userEvent.setup(),
) {
	while (screen.queryByRole("heading", { name }) === null) {
		await user.click(
			screen.queryByRole("button", { name: "Get started" }) ??
				screen.getByRole("button", { name: "Continue" }),
		);
	}
	return user;
}

test("in the browser, shows one Welcome step whose Go to Home closes it for good", async () => {
	// Arrange
	const user = userEvent.setup();
	const { router, dialog, unmount } = await openWelcome("/projects");

	// Act
	await user.click(within(dialog).getByRole("button", { name: "Go to Home" }));

	// Assert
	expect(within(dialog).queryByText("Solver")).toBeNull();
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(router.state.location.pathname).toBe("/");
	expect(localStorage.getItem(WELCOME_SEEN_KEY)).toBe("true");
	unmount();
	await renderWithRouter({ initialLocation: "/" });
	expect(screen.queryByRole("dialog")).toBeNull();
});

test.each([
	[
		"Escape",
		(user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}"),
	],
	[
		"the close control",
		(user: ReturnType<typeof userEvent.setup>) =>
			user.click(screen.getByRole("button", { name: "Close" })),
	],
])("in the browser, %s closes it and marks it seen", async (_, closeWith) => {
	// Arrange
	const user = userEvent.setup();
	await openWelcome();

	// Act
	await closeWith(user);

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(localStorage.getItem(WELCOME_SEEN_KEY)).toBe("true");
});

test("holds Continue until a choice has been staged, so the summary is never stale", async () => {
	// Arrange
	const { welcome } = inDesktopApp();
	let release: () => void = () => {};
	const staged = welcome.set;
	welcome.set = vi.fn(
		(choices) =>
			new Promise<void>((resolve) => {
				release = () => void staged(choices).then(resolve);
			}),
	);
	await openWelcome();
	const user = await goToStep("Work with an AI agent");

	// Act
	await user.click(
		screen.getByRole("switch", { name: /Let AI agents connect/ }),
	);
	const held = screen.getByRole("button", { name: "Continue" });
	const heldWhileStaging =
		held.hasAttribute("disabled") &&
		screen
			.getByRole("switch", { name: /Let AI agents connect/ })
			.hasAttribute("data-disabled");
	await act(async () => release());

	// Assert
	expect(heldWhileStaging).toBe(true);
	await waitFor(() => expect(held).toBeEnabled());
});

test("in the desktop app, shows nothing once the welcome has been shown", async () => {
	// Arrange
	const { welcome } = inDesktopApp({}, { shown: true });

	// Act
	await renderWithRouter({ initialLocation: "/" });

	// Assert
	await waitFor(() => expect(welcome.view).toHaveBeenCalled());
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("Skip setup closes the desktop dialog and marks it seen in the app", async () => {
	// Arrange
	const { welcome } = inDesktopApp();
	const user = userEvent.setup();
	await openWelcome();

	// Act
	await user.click(screen.getByRole("button", { name: "Skip setup" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(welcome.dismiss).toHaveBeenCalled();
	expect(welcome.apply).not.toHaveBeenCalled();
});

test("stages usage data, on until turned off, and its summary row goes back to the Data step", async () => {
	// Arrange
	const { welcome } = inDesktopApp({ usageData: true });
	await openWelcome();
	const user = await goToStep("Where Conductor keeps your work");
	const usage = screen.getByRole("switch", {
		name: "Share usage data with TransitionZero and our analytics provider",
	});
	expect(usage).toBeChecked();
	expect(screen.getByText("Settings › Storage and Diagnostics")).toBeVisible();

	// Act
	await user.click(usage);
	await goToStep("You're set up", user);
	const row = screen.getByRole("row", { name: "Usage data" });
	const value = row.textContent;
	await user.click(within(row).getByRole("button", { name: "Change" }));

	// Assert
	expect(welcome.set).toHaveBeenCalledWith({ usageData: false });
	expect(value).toBe("Usage dataOffChange");
	await screen.findByRole("heading", {
		name: "Where Conductor keeps your work",
	});
});

test("once closed, remembers it was shown, so a remounted shell does not open it again", async () => {
	// Arrange
	inDesktopApp();
	const user = userEvent.setup();
	const { queryClient } = await openWelcome();

	// Act
	await user.click(screen.getByRole("button", { name: "Skip setup" }));

	// Assert
	expect(queryClient.getQueryData(["desktop", "welcome", "view"])).toEqual({
		shown: true,
	});
});

test("stages choices while the computer is offline", async () => {
	// Arrange
	inDesktopApp();
	await openWelcome();
	onlineManager.setOnline(false);
	onTestFinished(() => onlineManager.setOnline(true));
	const user = await goToStep("Work with an AI agent");

	// Act
	await user.click(
		screen.getByRole("switch", { name: /Let AI agents connect/ }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled(),
	);
	expect(screen.getByText("Address")).toBeVisible();
});

test("walks the five steps, back and forward, and with nothing to restart for Go to Home applies and closes", async () => {
	// Arrange
	const { welcome } = inDesktopApp();
	await openWelcome();
	const user = await goToStep("Where Conductor keeps your work");

	// Act
	await user.click(screen.getByRole("button", { name: "Back" }));
	await screen.findByRole("heading", { name: "Solvers" });
	await goToStep("You're set up", user);
	await user.click(screen.getByRole("button", { name: "Go to Home" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(welcome.apply).toHaveBeenCalled();
	expect(welcome.dismiss).not.toHaveBeenCalled();
});

test("the summary shows each choice, and Change goes back to its step", async () => {
	// Arrange
	inDesktopApp({ gurobi: "ready" });
	server.use(
		getListFrameworkSolveOptionsMockHandler({
			items: [solverOption("TZ-HiGHS")],
		}),
	);
	await openWelcome();
	const user = await goToStep("You're set up");

	// Act
	const rows = screen.getAllByRole("row").map((row) => row.textContent);
	await user.click(
		within(screen.getByRole("row", { name: /AI agents/ })).getByRole("button", {
			name: "Change",
		}),
	);

	// Assert
	expect(rows).toEqual([
		"SolversTZ-HiGHS, GurobiChange",
		"Data folder~/tz-ps-conductorChange",
		"AI agentsOffChange",
	]);
	await screen.findByRole("heading", { name: "Work with an AI agent" });
});

test("in the browser, names the solver as the server names its HiGHS build", async () => {
	// Arrange
	server.use(
		getListFrameworkSolveOptionsMockHandler({
			items: [solverOption("TZ-HiGHS")],
		}),
	);

	// Act
	const { dialog } = await openWelcome();

	// Assert
	expect(
		await within(dialog).findByText("Solve with TZ-HiGHS or Gurobi"),
	).toBeVisible();
});

test("names the solver as the server names its HiGHS build", async () => {
	// Arrange
	inDesktopApp();
	server.use(
		getListFrameworkSolveOptionsMockHandler({
			items: [solverOption("TZ-HiGHS")],
		}),
	);

	// Act
	await openWelcome();
	await goToStep("Solvers");

	// Assert
	expect(screen.getByText("TZ-HiGHS")).toBeVisible();
	expect(screen.queryByText("HiGHS")).toBeNull();
});

test("names the solver HiGHS where the server offers no PyPSA options", async () => {
	// Arrange
	inDesktopApp();
	let refused = 0;
	server.use(
		http.get("*/frameworks/pypsa/solve-options", () => {
			refused += 1;
			return HttpResponse.json(
				{ title: "Not Found", status: 404 },
				{ status: 404 },
			);
		}),
	);

	// Act
	await openWelcome();
	await goToStep("Solvers");

	// Assert
	await waitFor(() => expect(refused).toBeGreaterThan(0));
	expect(screen.getByText("HiGHS")).toBeVisible();
	expect(screen.queryByText("TZ-HiGHS")).toBeNull();
});

test("with a change, asks the app to restart, and stays on the summary when the restart is cancelled", async () => {
	// Arrange
	const { welcome } = inDesktopApp({}, { apply: { outcome: "cancelled" } });
	await openWelcome();
	const user = await goToStep("Work with an AI agent");
	await user.click(
		screen.getByRole("switch", { name: /Let AI agents connect/ }),
	);
	await goToStep("You're set up", user);

	// Act
	await user.click(
		screen.getByRole("button", { name: "Restart and go to Home" }),
	);

	// Assert
	expect(welcome.apply).toHaveBeenCalled();
	expect(screen.getByRole("heading", { name: "You're set up" })).toBeVisible();
	expect(welcome.dismiss).not.toHaveBeenCalled();
});

test("closes once the restart is applied", async () => {
	// Arrange
	const { welcome } = inDesktopApp();
	await openWelcome();
	const user = await goToStep("Work with an AI agent");
	await user.click(
		screen.getByRole("switch", { name: /Let AI agents connect/ }),
	);
	await goToStep("You're set up", user);

	// Act
	await user.click(
		screen.getByRole("button", { name: "Restart and go to Home" }),
	);

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(welcome.apply).toHaveBeenCalled();
});

test("cannot be closed while the restart is being applied", async () => {
	// Arrange
	const { welcome } = inDesktopApp();
	let settle: (result: WelcomeApply) => void = () => {};
	welcome.apply = vi.fn(
		() => new Promise<WelcomeApply>((resolve) => (settle = resolve)),
	);
	await openWelcome();
	const user = await goToStep("Work with an AI agent");
	await user.click(
		screen.getByRole("switch", { name: /Let AI agents connect/ }),
	);
	await goToStep("You're set up", user);
	await user.click(
		screen.getByRole("button", { name: "Restart and go to Home" }),
	);

	// Act
	await user.keyboard("{Escape}");

	// Assert
	expect(screen.getByRole("dialog")).toBeVisible();
	expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
	expect(welcome.dismiss).not.toHaveBeenCalled();
	await act(async () => settle({ outcome: "cancelled" }));
});

test("shows why the app could not apply the settings", async () => {
	// Arrange
	inDesktopApp(
		{},
		{
			apply: {
				outcome: "invalid",
				errors: { "storage.root_path": "The folder cannot be written to" },
			},
		},
	);
	await openWelcome();
	const user = await goToStep("Where Conductor keeps your work");
	await user.click(screen.getByRole("button", { name: "Change…" }));
	await goToStep("You're set up", user);

	// Act
	await user.click(
		screen.getByRole("button", { name: "Restart and go to Home" }),
	);

	// Assert
	expect(
		await screen.findByText("The folder cannot be written to"),
	).toBeVisible();
	expect(screen.getByRole("dialog")).toBeVisible();
});

test("shows the message of a save that did not restart, such as one the config file refused", async () => {
	// Arrange
	inDesktopApp(
		{},
		{
			apply: {
				outcome: "not written",
				message:
					"Conductor could not write config.json, so it kept the previous settings.",
			},
		},
	);
	await openWelcome();
	const user = await goToStep("Where Conductor keeps your work");
	await user.click(screen.getByRole("button", { name: "Change…" }));
	await goToStep("You're set up", user);

	// Act
	await user.click(
		screen.getByRole("button", { name: "Restart and go to Home" }),
	);

	// Assert
	expect(
		await screen.findByText(
			"Conductor could not write config.json, so it kept the previous settings.",
		),
	).toBeVisible();
});

test("turning AI agents on shows the address and one setup prompt, and copies it", async () => {
	// Arrange
	const { welcome } = inDesktopApp();
	await openWelcome();
	const user = await goToStep("Work with an AI agent");
	const writeText = vi.spyOn(navigator.clipboard, "writeText");
	const prompt =
		"Add an MCP server named `conductor` that uses the Streamable HTTP transport at http://127.0.0.1:8080/api/mcp, then list my Conductor projects.";

	// Act
	await user.click(
		screen.getByRole("switch", { name: /Let AI agents connect/ }),
	);
	await user.click(await screen.findByRole("button", { name: "Copy prompt" }));

	// Assert
	expect(welcome.set).toHaveBeenCalledWith({ aiClients: true });
	expect(screen.getByText(prompt)).toBeVisible();
	expect(writeText).toHaveBeenCalledWith(prompt);
	expect(screen.queryByText(/Claude|Cursor|Codex/)).toBeNull();
	expect(
		screen.getByText(
			"Agents can connect once Conductor restarts its server, when you finish setup.",
		),
	).toBeVisible();
});

test("has no restart note for AI agents that were already on", async () => {
	// Arrange
	inDesktopApp({ aiClients: true, aiClientsSaved: true });
	await openWelcome();

	// Act
	await goToStep("Work with an AI agent");

	// Assert
	expect(screen.getByText("http://127.0.0.1:8080/api/mcp")).toBeVisible();
	expect(screen.queryByText(/Agents can connect once/)).toBeNull();
});

test("a changed folder offers the default back and says the server restarts at the end", async () => {
	// Arrange
	const { welcome } = inDesktopApp();
	await openWelcome();
	const user = await goToStep("Where Conductor keeps your work");

	// Act
	await user.click(screen.getByRole("button", { name: "Change…" }));
	await screen.findByText("~/Documents/Conductor");
	const noted =
		screen.queryByText(/restarts its server to use a new folder/) !== null;
	await user.click(screen.getByRole("button", { name: "Use the default" }));

	// Assert
	expect(noted).toBe(true);
	expect(welcome.chooseFolder).toHaveBeenLastCalledWith(true);
	expect(await screen.findByText("~/tz-ps-conductor")).toBeVisible();
	expect(
		screen.queryByText(/restarts its server to use a new folder/),
	).toBeNull();
});

test("a custom folder already saved says nothing of a restart until Use the default stages a change", async () => {
	// Arrange
	inDesktopApp({ folder: "~/Work" });
	await openWelcome();
	const user = await goToStep("Where Conductor keeps your work");
	const notedBefore =
		screen.queryByText(/restarts its server to use a new folder/) !== null;

	// Act
	await user.click(screen.getByRole("button", { name: "Use the default" }));

	// Assert
	expect(notedBefore).toBe(false);
	expect(
		await screen.findByText(/restarts its server to use a new folder/),
	).toBeVisible();
});

test("a folder an environment variable sets cannot be changed, and says why", async () => {
	// Arrange
	inDesktopApp({
		folder: "/srv/conductor",
		folderFixedBy: "TZ_PS_CONDUCTOR_DESKTOP_ROOT",
	});
	await openWelcome();

	// Act
	await goToStep("Where Conductor keeps your work");

	// Assert
	expect(screen.getByRole("button", { name: "Change…" })).toBeDisabled();
	expect(screen.queryByRole("button", { name: "Use the default" })).toBeNull();
	expect(
		screen.getByText(
			"The environment variable TZ_PS_CONDUCTOR_DESKTOP_ROOT sets this folder, so you cannot change it here.",
		),
	).toBeVisible();
});

test("the data step warns when Git is missing", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler({
			...capabilities(),
			network_history: {
				is_available: false,
				reason: "git-not-installed",
				detail: "",
			},
		}),
	);
	inDesktopApp();
	await openWelcome();

	// Act
	await goToStep("Where Conductor keeps your work");

	// Assert
	expect(
		await screen.findByText(
			"Git is not installed, so Conductor can't keep version history.",
		),
	).toBeVisible();
});

test("adding Gurobi shows the download, holds Continue until it ends, and Cancel stops it", async () => {
	// Arrange
	let finish: (result: GurobiInstall) => void = () => {};
	const { welcome, progress } = inDesktopApp(
		{},
		{ gurobi: () => new Promise((resolve) => (finish = resolve)) },
	);
	await openWelcome();
	const user = await goToStep("Solvers");

	// Act
	await user.click(screen.getByRole("button", { name: "Add licence…" }));
	progress(
		{ receivedBytes: 182_400_000, totalBytes: 412_000_000 },
		"~/gurobi.lic",
	);
	await screen.findByText("Downloading… 182.4 of 412.0 MB");
	const licenceShown = screen.queryByText("~/gurobi.lic") !== null;
	const continueDisabled = screen
		.getByRole("button", { name: "Continue" })
		.hasAttribute("disabled");
	const backDisabled = screen
		.getByRole("button", { name: "Back" })
		.hasAttribute("disabled");
	await user.click(screen.getByRole("button", { name: "Cancel" }));
	await act(async () => finish({ outcome: "cancelled" }));

	// Assert
	expect(licenceShown).toBe(true);
	expect(screen.queryByText(/Downloading/)).toBeNull();
	expect([continueDisabled, backDisabled]).toEqual([true, true]);
	expect(welcome.cancelGurobi).toHaveBeenCalled();
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled(),
	);
	expect(screen.getByRole("button", { name: "Add licence…" })).toBeVisible();
});

test("shows Gurobi as ready once added, and a refusal under its row", async () => {
	// Arrange
	inDesktopApp(
		{},
		{
			gurobi: () =>
				Promise.resolve({
					outcome: "refused",
					message: "Keep the licence file outside Conductor's Gurobi folder",
				}),
		},
	);
	await openWelcome();
	const user = await goToStep("Solvers");

	// Act
	await user.click(screen.getByRole("button", { name: "Add licence…" }));

	// Assert
	expect(
		await screen.findByText(
			"Keep the licence file outside Conductor's Gurobi folder",
		),
	).toBeVisible();
});

test("shows Gurobi as not available, with no button, on a computer that cannot add it", async () => {
	// Arrange
	inDesktopApp({ gurobi: "unavailable" });
	await openWelcome();

	// Act
	await goToStep("Solvers");

	// Assert
	expect(screen.getByText("Not available on this computer")).toBeVisible();
	expect(screen.queryByRole("button", { name: "Add licence…" })).toBeNull();
});

test("sends each step it leaves by Continue or Back, and none for Welcome or the summary", async () => {
	// Arrange
	inDesktopApp();
	const track = startUserpilot();
	await openWelcome();
	const user = await goToStep("You're set up");

	// Act
	await user.click(screen.getByRole("button", { name: "Back" }));
	await user.click(screen.getByRole("button", { name: "Back" }));

	// Assert
	expect(track.mock.calls).toEqual([
		["welcome_step_completed", { step: "solver", via: "continue" }],
		["welcome_step_completed", { step: "data_folder", via: "continue" }],
		["welcome_step_completed", { step: "ai_agents", via: "continue" }],
		["welcome_step_completed", { step: "ai_agents", via: "back" }],
	]);
});

test.each([
	[
		"Skip setup",
		(user: ReturnType<typeof userEvent.setup>) =>
			user.click(screen.getByRole("button", { name: "Skip setup" })),
	],
	[
		"Escape",
		(user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}"),
	],
])(
	"%s sends the welcome as skipped, with the choices as they stand",
	async (_, skipWith) => {
		// Arrange
		inDesktopApp({ gurobi: "ready", folder: "~/Work" });
		const track = startUserpilot();
		const user = userEvent.setup();
		await openWelcome();

		// Act
		await skipWith(user);

		// Assert
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(track.mock.calls).toEqual([
			[
				"welcome_completed",
				{
					solver: "gurobi",
					ai_agents: "off",
					data_folder: "custom",
					skipped: "yes",
				},
			],
		]);
	},
);

test("finishing sends the welcome and each choice it changed, once, before it applies them", async () => {
	// Arrange
	const { welcome } = inDesktopApp({}, { apply: { outcome: "cancelled" } });
	const track = startUserpilot();
	await openWelcome();
	const user = await goToStep("Solvers");
	await user.click(screen.getByRole("button", { name: "Add licence…" }));
	await goToStep("Where Conductor keeps your work", user);
	await user.click(screen.getByRole("button", { name: "Change…" }));
	await goToStep("Work with an AI agent", user);
	await user.click(
		screen.getByRole("switch", { name: /Let AI agents connect/ }),
	);
	await goToStep("You're set up", user);
	track.mockClear();
	const finish = screen.getByRole("button", { name: "Restart and go to Home" });

	// Act
	await user.click(finish);
	await waitFor(() => expect(finish).toBeEnabled());
	await user.click(finish);

	// Assert
	await waitFor(() => expect(welcome.apply).toHaveBeenCalledTimes(2));
	expect(track.mock.calls).toEqual([
		[
			"welcome_completed",
			{
				solver: "gurobi",
				ai_agents: "on",
				data_folder: "custom",
				skipped: "no",
			},
		],
		["ai_agents_toggled", { on: "yes", where: "welcome" }],
	]);
	expect(track.mock.invocationCallOrder.at(-1)).toBeLessThan(
		vi.mocked(welcome.apply).mock.invocationCallOrder[0] ?? 0,
	);
});

test.each(["cancelled", "failed"] as const)(
	"a welcome whose apply is %s, then skipped, is sent once, as finished",
	async (outcome) => {
		// Arrange
		inDesktopApp({}, { apply: { outcome } });
		const track = startUserpilot();
		await openWelcome();
		const user = await goToStep("You're set up");
		track.mockClear();
		await user.click(screen.getByRole("button", { name: "Go to Home" }));
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Go to Home" })).toBeEnabled(),
		);

		// Act
		await user.keyboard("{Escape}");

		// Assert
		await waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
		);
		expect(
			track.mock.calls.filter(([event]) => event === "welcome_completed"),
		).toEqual([
			[
				"welcome_completed",
				{
					solver: "highs",
					ai_agents: "off",
					data_folder: "default",
					skipped: "no",
				},
			],
		]);
	},
);

test("finishing with usage data off sends it last, and gives it time to go before the app stops Userpilot", async () => {
	// Arrange
	const { welcome } = inDesktopApp({ usageData: true });
	const track = startUserpilot();
	await openWelcome();
	const user = await goToStep("Where Conductor keeps your work");
	await user.click(
		screen.getByRole("switch", {
			name: "Share usage data with TransitionZero and our analytics provider",
		}),
	);
	await goToStep("You're set up", user);
	track.mockClear();

	// Act
	await user.click(screen.getByRole("button", { name: "Go to Home" }));
	const sentBeforeApply = vi.mocked(welcome.apply).mock.calls.length === 0;

	// Assert
	expect(track.mock.calls).toEqual([
		[
			"welcome_completed",
			{
				solver: "highs",
				ai_agents: "off",
				data_folder: "default",
				skipped: "no",
			},
		],
		["usage_data_turned_off", { where: "welcome" }],
	]);
	expect(sentBeforeApply).toBe(true);
	await waitFor(() => expect(welcome.apply).toHaveBeenCalled());
});

test.each([
	[{ outcome: "installed" } as const, "added"],
	[{ outcome: "cancelled" } as const, "cancelled"],
	[{ outcome: "refused", message: "No licence" } as const, "failed"],
])("adding Gurobi that ends %o sends %s", async (result, outcome) => {
	// Arrange
	inDesktopApp({}, { gurobi: () => Promise.resolve(result) });
	const track = startUserpilot();
	await openWelcome();
	const user = await goToStep("Solvers");
	track.mockClear();

	// Act
	await user.click(screen.getByRole("button", { name: "Add licence…" }));

	// Assert
	await waitFor(() =>
		expect(track.mock.calls).toEqual([
			["gurobi_licence_added", { outcome, where: "welcome" }],
		]),
	);
});

test("copying the address or the prompt sends which was copied", async () => {
	// Arrange
	inDesktopApp({ aiClients: true, aiClientsSaved: true });
	const track = startUserpilot();
	await openWelcome();
	const user = await goToStep("Work with an AI agent");
	track.mockClear();

	// Act
	await user.click(screen.getByRole("button", { name: "Copy" }));
	await user.click(screen.getByRole("button", { name: "Copy prompt" }));

	// Assert
	await waitFor(() =>
		expect(track.mock.calls).toEqual([
			["mcp_setup_copied", { what: "address", where: "welcome" }],
			["mcp_setup_copied", { what: "prompt", where: "welcome" }],
		]),
	);
});

const NEWSLETTER = { portalId: "123", formId: "abc" };
const SUBMIT_URL =
	"https://api.hsforms.com/submissions/v3/integration/submit/123/abc";

async function subscribeAs(email: string) {
	const user = await goToStep("Work with an AI agent");
	await user.click(screen.getByRole("button", { name: "Continue" }));
	await screen.findByRole("heading", { name: "Stay in touch" });
	await user.type(screen.getByLabelText("Email address"), `${email}{Enter}`);
	return user;
}

test("with no newsletter form, shows no Updates step", async () => {
	// Arrange
	inDesktopApp();

	// Act
	const { dialog } = await openWelcome();

	// Assert
	expect(within(dialog).getByText("Start")).toBeVisible();
	expect(within(dialog).queryByText("Updates")).toBeNull();
});

test("subscribes once, as Conductor, and keeps the subscribed state when the step is left and shown again", async () => {
	// Arrange
	inDesktopApp({ newsletter: NEWSLETTER });
	const track = startUserpilot();
	const bodies: unknown[] = [];
	let answer: () => void = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		http.post(SUBMIT_URL, async ({ request }) => {
			bodies.push(await request.json());
			await answered;
			return HttpResponse.json({ inlineMessage: "Thanks" });
		}),
	);
	await openWelcome();
	expect(screen.getByText("Updates")).toBeVisible();

	// Act
	const user = await subscribeAs("ada@example.com");
	const subscribe = screen.getByRole("button", { name: "Subscribe" });
	await waitFor(() => expect(subscribe).toBeDisabled());
	expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
	await act(async () => answer());
	await screen.findByText("ada@example.com", { exact: false });
	await user.click(screen.getByRole("button", { name: "Back" }));
	await user.click(screen.getByRole("button", { name: "Continue" }));

	// Assert
	expect(screen.getByText(/as ada@example\.com/)).toBeVisible();
	expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
	expect(bodies).toEqual([
		{
			fields: [{ name: "email", value: "ada@example.com" }],
			submittedAt: expect.any(Number),
			context: { pageName: "Conductor" },
		},
	]);
	expect(track).toHaveBeenCalledWith("newsletter_subscribed");
	await user.click(screen.getByRole("button", { name: "Continue" }));
	await screen.findByRole("heading", { name: "You're set up" });
});

test.each([
	[
		"a 400 for an invalid email",
		() =>
			HttpResponse.json(
				{ status: "error", errors: [{ errorType: "INVALID_EMAIL" }] },
				{ status: 400 },
			),
		"Enter an email address, like name@example.com",
		{ reason: "invalid_email" },
	],
	[
		"another error",
		() => HttpResponse.json({ status: "error" }, { status: 500 }),
		"Couldn't subscribe. Check your connection and try again.",
		{ reason: "http_error", status: 500 },
	],
	[
		"no connection",
		() => HttpResponse.error(),
		"Couldn't subscribe. Check your connection and try again.",
		{ reason: "network" },
	],
])(
	"shows %s under the field, keeps the email, and Skip still goes to Start",
	async (_, respond, message, failure) => {
		// Arrange
		inDesktopApp({ newsletter: NEWSLETTER });
		const track = startUserpilot();
		server.use(http.post(SUBMIT_URL, respond));
		await openWelcome();

		// Act
		const user = await subscribeAs("ada@example.com");

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(message);
		expect(screen.getByLabelText("Email address")).toHaveValue(
			"ada@example.com",
		);
		expect(track).toHaveBeenCalledWith("newsletter_subscribe_failed", failure);
		await user.click(screen.getByRole("button", { name: "Skip" }));
		await screen.findByRole("heading", { name: "You're set up" });
	},
);

test("drops an email typed but not sent when the step is left", async () => {
	// Arrange
	inDesktopApp({ newsletter: NEWSLETTER });
	await openWelcome();
	const user = await goToStep("Work with an AI agent");
	await user.click(screen.getByRole("button", { name: "Continue" }));
	await user.type(screen.getByLabelText("Email address"), "ada@example.com");

	// Act
	await user.click(screen.getByRole("button", { name: "Back" }));
	await user.click(screen.getByRole("button", { name: "Continue" }));

	// Assert
	expect(screen.getByLabelText("Email address")).toHaveValue("");
});

test("records a timeout while reading a 400's body as a timeout", async () => {
	// Arrange
	inDesktopApp({ newsletter: NEWSLETTER });
	const track = startUserpilot();
	await openWelcome();
	const user = await goToStep("Work with an AI agent");
	await user.click(screen.getByRole("button", { name: "Continue" }));
	await screen.findByRole("heading", { name: "Stay in touch" });
	vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
		ok: false,
		status: 400,
		json: () => Promise.reject(new DOMException("timed out", "TimeoutError")),
	} as unknown as Response);

	// Act
	await user.type(
		screen.getByLabelText("Email address"),
		"ada@example.com{Enter}",
	);

	// Assert
	await screen.findByRole("alert");
	expect(track).toHaveBeenCalledWith("newsletter_subscribe_failed", {
		reason: "timeout",
	});
});

test("sends no newsletter event once usage data is switched off, and still subscribes", async () => {
	// Arrange
	inDesktopApp({ newsletter: NEWSLETTER, usageData: true });
	const track = startUserpilot();
	server.use(http.post(SUBMIT_URL, () => HttpResponse.json({})));
	await openWelcome();
	const user = await goToStep("Where Conductor keeps your work");
	await user.click(
		screen.getByRole("switch", {
			name: "Share usage data with TransitionZero and our analytics provider",
		}),
	);

	// Act
	await subscribeAs("ada@example.com");

	// Assert
	await screen.findByText(/as ada@example\.com/);
	expect(track.mock.calls.map(([name]) => name)).not.toContain(
		"newsletter_subscribed",
	);
});

test("sends one request for two submits in a row", async () => {
	// Arrange
	inDesktopApp({ newsletter: NEWSLETTER });
	let posts = 0;
	server.use(
		http.post(SUBMIT_URL, () => {
			posts += 1;
			return HttpResponse.json({});
		}),
	);
	await openWelcome();
	const user = await goToStep("Work with an AI agent");
	await user.click(screen.getByRole("button", { name: "Continue" }));
	await user.type(screen.getByLabelText("Email address"), "ada@example.com");
	const form = screen.getByLabelText("Email address").closest("form");

	// Act
	act(() => {
		fireEvent.submit(form as HTMLFormElement);
		fireEvent.submit(form as HTMLFormElement);
	});

	// Assert
	await screen.findByText(/as ada@example\.com/);
	expect(posts).toBe(1);
});
