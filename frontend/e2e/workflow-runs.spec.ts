import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { iberia, shortOfSupply, uniqueName } from "./support/seed";
import { expectScreen } from "./support/visual";

const RUN_NAME = "raise-gas";

// A solve takes some seconds on a loaded machine, and the page polls each 5 seconds.
const PASS_TIMEOUT_MS = 60_000;

async function openProject(page: Page, project: string) {
	await page.goto(`/projects/${encodeURIComponent(project)}`);
	await expect(
		page.getByRole("main").getByRole("heading", { name: project, level: 1 }),
	).toBeVisible();
}

function node(page: Page, name: string) {
	return page.getByRole("group", { name, exact: true });
}

function runLink(page: Page) {
	return page.getByRole("main").getByRole("link", { name: RUN_NAME });
}

function passDot(page: Page, name: string | RegExp) {
	return page
		.getByRole("group", { name: "Passes" })
		.getByRole("button", { name });
}

test("a workflow shows under its project in the sidebar, and opens its latest run", async ({
	page,
	request,
	workflowRuns,
}, testInfo) => {
	// Arrange
	const base = await iberia(request, {
		project: uniqueName(testInfo, "Sidebar"),
		network: "iberia-base",
	});
	await workflowRuns.runRaiseGas(base);
	const latest = await workflowRuns.runRaiseGas(base);
	await openProject(page, base.project);

	// Act
	await page
		.getByRole("navigation", { name: "Projects" })
		.getByRole("link", { name: RUN_NAME })
		.click();

	// Assert
	await expect(page).toHaveURL(`/workflow-runs/${latest}`);
	await expect(node(page, "Check (check-gas)")).toBeVisible();
});

test("the proving workflow of milestone 1 shows each node's status during the run, each pass as it ends, and the reason of each infeasible pass", async ({
	page,
	request,
	workflowRuns,
}, testInfo) => {
	// Arrange
	test.setTimeout(300_000);
	const base = await shortOfSupply(request, {
		project: uniqueName(testInfo, "Proving"),
		network: "short-of-supply",
	});
	const run = await workflowRuns.startRaiseGas(base);
	await openProject(page, base.project);

	// Act
	await runLink(page).click();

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
	workflowRuns,
}, testInfo) => {
	// Arrange
	test.setTimeout(180_000);
	const base = await shortOfSupply(request, {
		project: uniqueName(testInfo, "Pass limit"),
		network: "short-of-supply",
	});
	await workflowRuns.runRaiseGas(base, { maxPasses: 3 });
	await openProject(page, base.project);

	// Act
	await runLink(page).click();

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
		workflowRuns,
	}) => {
		// Arrange
		test.setTimeout(120_000);
		const { project, network } = await iberia(request, {
			project: "Workflows",
			network: "iberia-base",
		});
		const id = await workflowRuns.runRaiseGas({ project, network });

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

	test("expanding the check shows its has_component in full", async ({
		page,
		request,
		workflowRuns,
	}) => {
		// Arrange
		test.setTimeout(120_000);
		const base = await iberia(request, {
			project: "Expand",
			network: "iberia-base",
		});
		const id = await workflowRuns.runRaiseGas(base);
		await page.goto(`/workflow-runs/${id}`);
		const check = node(page, "Check (check-gas)");

		// Act
		await check
			.getByRole("button", { name: "Expand Check (check-gas)" })
			.click();

		// Assert
		await expect(
			check.getByText('{component_type: "Generator", name: "gas"}'),
		).toBeVisible();
		await expect(
			check.getByRole("button", { name: "Collapse Check (check-gas)" }),
		).toBeVisible();
	});
});
