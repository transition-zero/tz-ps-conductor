import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { beforeEach, expect, test } from "vitest";
import {
	componentTypeLink,
	readComponentTypeOnly,
} from "@/features/shell/tab-links";
import { act, renderWithRouter } from "@/test/render";
import { server } from "@/test/server";

const NETWORK = "/projects/gb/networks/zonal";

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

function version(number: number) {
	return {
		version_id: `v${number}`,
		version_number: number,
		title: `Edit ${number}`,
		created_at: "2026-11-01T09:30:00Z",
		copied_from: null,
		parent_version_id: number > 1 ? `v${number - 1}` : null,
		status: "not_run",
	} satisfies NetworkVersion;
}

beforeEach(() => {
	const network = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v7",
		status: "not_run",
		timesteps: [],
		component_counts: {},
	});
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null ? network : { ...network, version_id: asked };
		}),
		getGetNetworkVersionMockHandler(({ params }) => ({
			...version(3),
			version_id: String(params.versionId),
		})),
		getListNetworkVersionsMockHandler({
			items: Array.from({ length: 7 }, (_, index) => version(index + 1)),
		}),
		getListFrameworkComponentTypesMockHandler({ items: [] }),
		getGetNetworkSnapshotWeightingsMockHandler({
			version_id: "v7",
			weightings: {},
		}),
		getListRunsMockHandler(page([])),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(page([])),
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
		}),
	);
});

function onlyOf(router: { history: { location: { search: string } } }) {
	return readComponentTypeOnly(router.history.location.search);
}

const NAMES = ["0001", "1e3", "true", "null", '{"a":1}', "Z1 2"];

for (const [route, version] of [
	["a network's", null],
	["an earlier version's", "v3"],
] as const) {
	const base =
		version === null
			? `${NETWORK}/components/links`
			: `${NETWORK}/versions/${version}/components/links`;

	test.each(NAMES)(
		`the raw reader keeps a typed ?only=%s on ${route} Components tab as written`,
		async (name) => {
			// Act
			const { router } = await renderWithRouter({
				initialLocation: `${base}?only=${encodeURIComponent(name)}`,
			});

			// Assert
			expect(onlyOf(router)).toBe(name);
		},
	);

	test.each([...NAMES, '"quoted"'])(
		`${route} Components tab reads back the ?only=%s a link writes`,
		async (name) => {
			// Arrange
			const { router } = await renderWithRouter({ initialLocation: base });

			// Act
			await act(() =>
				router.navigate(
					componentTypeLink("gb", "zonal", version, "links", name),
				),
			);

			// Assert
			expect(onlyOf(router)).toBe(name);
			expect(router.state.location.search).toMatchObject({ only: name });
		},
	);
}
