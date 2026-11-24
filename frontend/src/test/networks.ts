import {
	getDeleteNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { http } from "msw";
import { network, networkPage, project, projectPage } from "./fixtures";
import { problemResponse } from "./problem";
import { renderWithRouter, screen } from "./render";
import { server } from "./server";

export function serveIberiaWithBase() {
	const state = { deleted: false, networkReadsAfterDelete: 0 };
	const base = network("Iberia 2035", "iberia-base");
	const other = network("Iberia 2035", "iberia-highvre");
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetProjectMockHandler(project("Iberia 2035")),
		getListNetworksMockHandler(() =>
			networkPage(state.deleted ? [other] : [base, other]),
		),
		getListNetworkVersionsMockHandler({ items: [] }),
		http.get("*/projects/:project/networks/:name", () => {
			if (!state.deleted) {
				return Response.json(base);
			}
			state.networkReadsAfterDelete += 1;
			return problemResponse(404, "network-not-found", "no network");
		}),
		getDeleteNetworkMockHandler(() => {
			state.deleted = true;
		}),
	);
	return state;
}

export async function renderComponentGrid(type = "generators") {
	const rendered = await renderWithRouter({
		initialLocation: `/projects/Iberia%202035/networks/iberia-base/components/${type}`,
	});
	await screen.findByRole("heading", { level: 1 });
	return rendered;
}
