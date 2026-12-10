import {
	getGetNetworkDerivedValueResultsMockHandler,
	getQueryNetworkMeasuresMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunMockHandler,
	getGetRunResponseMock,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { server } from "@/test/server";

// The Statistics card reads a solved network's run, measures and derived values. A test of
// another part of the Overview, whose network may carry a run id, calls this so those reads
// answer with nothing; a test of the card answers them itself.
export function overviewReads() {
	server.use(
		getGetRunMockHandler(({ params }) =>
			getGetRunResponseMock({
				id: String(params.id),
				status: "succeeded",
				output_version_id: null,
				started_at: "2026-12-06T14:00:00Z",
				finished_at: "2026-12-06T14:05:00Z",
			}),
		),
		getQueryNetworkMeasuresMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? "v1",
			timesteps: [],
			group_by: [],
			measures: [],
			measures_computing: [],
			measures_unavailable: [],
		})),
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: [],
		}),
		getGetNetworkDerivedValueResultsMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? "v1",
			authoring_run_id: null,
			timesteps: [],
			derived_values: [],
			measures_computing: [],
			measures_unavailable: [],
			is_live: true,
		})),
	);
}
