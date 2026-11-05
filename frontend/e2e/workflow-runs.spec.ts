import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { iberia, shortOfSupply, uniqueName } from "./support/seed";
import { expectScreen } from "./support/visual";
import { runRaiseGas, startRaiseGas } from "./support/workflow-run";

const KONAMI_CODE = [
	"ArrowUp",
	"ArrowUp",
	"ArrowDown",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"ArrowLeft",
	"ArrowRight",
	"b",
	"a",
];

const RUN_NAME = "raise-gas";

// A solve takes some seconds on a loaded machine, and the page polls each 5 seconds.
const PASS_TIMEOUT_MS = 60_000;

async function openSettings(page: Page) {
	await page
		.getByRole("complementary")
		.getByRole("button", { name: "Settings" })
		.click();
	return page.getByRole("dialog", { name: "Settings" });
}

async function turnOnBetaMode(page: Page) {
	await switchOnBetaSetting(page, await openSettings(page));
}

async function switchOnBetaSetting(page: Page, settings: Locator) {
	await expect(settings).toBeVisible();
	for (const key of KONAMI_CODE) {
		await page.keyboard.press(key);
	}
	await settings.getByRole("checkbox", { name: "Beta features" }).click();
	await settings.getByRole("button", { name: "Close" }).click();
	await expect(settings).toBeHidden();
}

async function openProject(page: Page, project: string) {
	await page.goto(`/projects/${encodeURIComponent(project)}`);
	await expect(
		page.getByRole("main").getByRole("heading", { name: project, level: 1 }),
	).toBeVisible();
}

function node(page: Page, name: string) {
	return page.getByRole("group", { name, exact: true });
}

function passDot(page: Page, name: string | RegExp) {
	return page
		.getByRole("group", { name: "Passes" })
		.getByRole("button", { name });
}

test("with beta mode off, a workflow run has no page and no link, until the Konami code shows the beta setting", async ({
	page,
	request,
	server,
}, testInfo) => {
	// Arrange
	const base = await iberia(request, {
		project: uniqueName(testInfo, "Beta"),
		network: "iberia-base",
	});
	const id = await runRaiseGas(server, base);

	// Act
	await openProject(page, base.project);

	// Assert
	await expect(
		page.getByRole("main").getByRole("link", { name: base.network }),
	).toBeVisible();
	await expect(
		page.getByRole("heading", { name: "Workflow runs" }),
	).toHaveCount(0);
	await expect(page.getByRole("link", { name: RUN_NAME })).toHaveCount(0);
	await page.goto(`/workflow-runs/${id}`);
	await expect(page.getByText("Page not found")).toBeVisible();
	const settings = await openSettings(page);
	await expect(settings.getByText("No settings yet.")).toBeVisible();
	await switchOnBetaSetting(page, settings);
	await openProject(page, base.project);
	await expect(page.getByRole("link", { name: RUN_NAME })).toBeVisible();
});

test("the proving workflow of milestone 1 shows each node's status during the run, each pass as it ends, and the reason of each infeasible pass", async ({
	page,
	request,
	server,
}, testInfo) => {
	// Arrange
	test.setTimeout(300_000);
	const base = await shortOfSupply(request, {
		project: uniqueName(testInfo, "Proving"),
		network: "short-of-supply",
	});
	const run = await startRaiseGas(server, base);
	await openProject(page, base.project);
	await turnOnBetaMode(page);

	// Act
	await page.getByRole("link", { name: RUN_NAME }).click();

	// Assert
	for (const name of [
		"Load (load)",
		"Check (check-gas)",
		"Loop until (raise-loop)",
		"Solve (solve)",
		"Change (raise)",
		"Save (save)",
	]) {
		await expect(node(page, name)).toBeVisible();
	}
	await expect(node(page, "Loop until (raise-loop)")).toContainText("Running");
	await expect(node(page, "Solve (solve)")).toContainText("Running");
	await expect(passDot(page, "Pass 1: Running")).toBeVisible();
	await expect(node(page, "Save (save)")).toContainText("Not started");
	run.releaseFirstSolve();
	for (const pass of [1, 2, 3, 4]) {
		await expect(passDot(page, `Pass ${pass}: Infeasible`)).toBeVisible({
			timeout: PASS_TIMEOUT_MS,
		});
	}
	await expect(passDot(page, "Pass 5: Succeeded")).toBeVisible({
		timeout: PASS_TIMEOUT_MS,
	});
	await expect(node(page, "Save (save)")).toContainText("Succeeded", {
		timeout: PASS_TIMEOUT_MS,
	});
	await run.ended;
	await expect(node(page, "Change (raise)")).toContainText("Skipped");
	for (const pass of [1, 2, 3, 4]) {
		await passDot(page, `Pass ${pass}: Infeasible`).click();
		await expect(node(page, "Solve (solve)")).toContainText(
			/Infeasible.*reason.*infeasible/,
		);
		await expect(node(page, "Change (raise)")).toContainText("Succeeded");
	}
});

test("with a pass limit of 3, the loop shows not converged, and the step after it shows not started", async ({
	page,
	request,
	server,
}, testInfo) => {
	// Arrange
	test.setTimeout(180_000);
	const base = await shortOfSupply(request, {
		project: uniqueName(testInfo, "Pass limit"),
		network: "short-of-supply",
	});
	await runRaiseGas(server, base, { maxPasses: 3 });
	await openProject(page, base.project);
	await turnOnBetaMode(page);

	// Act
	await page.getByRole("link", { name: RUN_NAME }).click();

	// Assert
	await expect(node(page, "Loop until (raise-loop)")).toContainText(
		"Not converged",
	);
	for (const pass of [1, 2, 3]) {
		await expect(passDot(page, `Pass ${pass}: Infeasible`)).toBeVisible();
	}
	await expect(passDot(page, /^Pass 4/)).toHaveCount(0);
	await expect(node(page, "Save (save)")).toContainText("Not started");
});

test.describe("a project with one workflow run", () => {
	test.use({ isolatedServer: true });

	test("a network with no gas generator shows the check as failed with its reason, and every later step as not started, with the variables above the graph and the code beside it @visual", async ({
		page,
		request,
		server,
	}) => {
		// Arrange
		test.setTimeout(120_000);
		const { project, network } = await iberia(request, {
			project: "Workflows",
			network: "iberia-base",
		});
		const id = await runRaiseGas(server, { project, network });
		await page.addInitScript(() => localStorage.setItem("composer.beta", "on"));

		// Act
		await page.goto(`/workflow-runs/${id}`);

		// Assert
		await expect(node(page, "Load (load)")).toHaveAccessibleDescription(
			"Reads one saved version of a network from its project.",
		);
		await expect(node(page, "Check (check-gas)")).toContainText(
			/Failed.*reason.*gas/,
		);
		for (const name of [
			"Loop until (raise-loop)",
			"Solve (solve)",
			"Change (raise)",
			"Save (save)",
		]) {
			await expect(node(page, name)).toContainText("Not started");
		}
		await expect(page.getByRole("list", { name: "Variables" })).toContainText(
			`base = ${project} / ${network}`,
		);
		await expect(page.getByRole("region", { name: "Code" })).toContainText(
			"generated by tz_ps_workflow",
		);
		await expectScreen(page, "workflow-run");
	});
});
