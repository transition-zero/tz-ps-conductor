import {
	getDeleteNetworkMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { delay, http } from "msw";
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

export type ReservedListing = "a network" | "no network" | "loading" | "failed";

// Serve it after any handler for every project's listing: the handler served last wins.
export function serveReservedListing(listing: ReservedListing) {
	server.use(
		http.get("*/projects/_unassigned/networks", async () => {
			if (listing === "loading") {
				await delay("infinite");
			}
			if (listing === "failed") {
				return Response.json({}, { status: 500 });
			}
			return Response.json(
				networkPage(
					listing === "a network"
						? [network("_unassigned", "loose-network")]
						: [],
				),
			);
		}),
	);
}

export async function renderComponentGrid(type = "generators") {
	const rendered = await renderWithRouter({
		initialLocation: `/projects/Iberia%202035/networks/iberia-base/components/${type}`,
	});
	await screen.findByRole("heading", { level: 1 });
	return rendered;
}
