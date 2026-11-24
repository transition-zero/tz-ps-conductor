import { test as base } from "@playwright/test";
import { type ConductorServer, startServer } from "./server";
import { WorkflowRuns } from "./workflow-run";

interface TestFixtures {
	isolatedServer: boolean;
	server: ConductorServer;
	workflowRuns: WorkflowRuns;
}

interface WorkerFixtures {
	workerServer: ConductorServer;
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
	isolatedServer: [false, { option: true }],
	workerServer: [
		// biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixtures a function takes from its first parameter's pattern.
		async ({}, use) => {
			const server = await startServer();
			await use(server);
			await server.stop();
		},
		{ scope: "worker", timeout: 90_000 },
	],
	server: [
		async ({ isolatedServer, workerServer }, use) => {
			if (!isolatedServer) {
				await use(workerServer);
				return;
			}
			const server = await startServer();
			await use(server);
			await server.stop();
		},
		{ timeout: 90_000 },
	],
	workflowRuns: async ({ server }, use) => {
		const workflowRuns = new WorkflowRuns(server);
		await use(workflowRuns);
		await workflowRuns.stopScripts();
	},
	baseURL: async ({ server }, use) => {
		await use(server.url);
	},
});

export { expect } from "@playwright/test";
