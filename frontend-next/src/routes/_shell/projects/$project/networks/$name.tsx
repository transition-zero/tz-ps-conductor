import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { StaleDraftBand } from "@/features/drafts/stale-draft-band";
import { loadDraft } from "@/features/drafts/store";
import { NetworkTabs } from "@/features/shell/network-tabs";
import { isApiNotFound } from "@/lib/errors";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name",
)({
	beforeLoad: async ({ context, params }) => {
		try {
			await context.queryClient.query({
				...getGetNetworkQueryOptions(params.project, params.name),
				staleTime: "static",
			});
		} catch (error) {
			if (isApiNotFound(error)) throw notFound();

			throw error;
		}
	},
	loader: ({ params, location }) => {
		// An earlier version, /projects/$project/networks/$name/versions/$version/…, shows
		// no draft, so it never waits on the draft database.
		const [, , , , , versions, version] = location.pathname.split("/");
		if (versions === "versions" && version) return;
		return loadDraft(params.project, params.name);
	},
	component: NetworkLayout,
});

function NetworkLayout() {
	const { project, name } = Route.useParams();
	return (
		<>
			<NetworkTabs />
			<StaleDraftBand project={project} name={name} />
			<Outlet />
		</>
	);
}
