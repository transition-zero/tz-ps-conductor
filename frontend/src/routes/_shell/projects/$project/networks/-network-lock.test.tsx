import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { beforeEach, expect, test, vi } from "vitest";
import { renderWithRouter, screen } from "@/test/render";
import { server } from "@/test/server";

const seen = vi.hoisted(() => ({ access: [] as (string | undefined)[] }));

vi.mock("@/features/networks/network-overview", async () => {
	const { useEffect } = await import("react");
	const { draftAccess } = await import("@/features/drafts/store");
	return {
		NetworkOverview: ({ project, name }: { project: string; name: string }) => {
			useEffect(() => {
				seen.access.push(draftAccess(project, name));
			}, [project, name]);
			return <p>The overview</p>;
		},
	};
});

beforeEach(() => {
	seen.access = [];
	server.use(
		getGetNetworkMockHandler(
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				version_id: "v2",
			}),
		),
	);
});

test("a network's page mounts once its draft's lock is asked for", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/projects/gb/networks/zonal" });

	// Assert
	expect(await screen.findByText("The overview")).toBeVisible();
	expect(seen.access[0]).toMatch(/^(pending|writer)$/);
});
