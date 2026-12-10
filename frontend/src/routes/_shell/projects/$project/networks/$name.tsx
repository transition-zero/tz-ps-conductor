import {
	createFileRoute,
	notFound,
	Outlet,
	useMatches,
} from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { noteSavesWhileRead } from "@/features/drafts/draft-lock";
import { StaleDraftBand } from "@/features/drafts/stale-draft-band";
import { loadDraft } from "@/features/drafts/store";
import { useDraftLock } from "@/features/drafts/use-draft-lock";
import { useFollowNetwork } from "@/features/networks/use-follow-network";
import { useRememberNetwork } from "@/features/palette/use-remember-network";
import { ErrorPage } from "@/features/shell/error-page";
import { NetworkTabs } from "@/features/shell/network-tabs";
import { isApiNotFound } from "@/lib/errors";
import { queryAgainIfCancelled } from "@/lib/query-client";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name",
)({
	beforeLoad: async ({ context, params }) => {
		noteSavesWhileRead(params.project, params.name);
		try {
			await queryAgainIfCancelled(context.queryClient, {
				...getGetNetworkQueryOptions(params.project, params.name),
				staleTime: "static",
			});
		} catch (error) {
			if (isApiNotFound(error)) throw notFound();

			throw error;
		}
	},
	loader: ({ params, location }) => {
		// An earlier version shows no draft, so it never waits on the draft database.
		if (isEarlierVersion(location.pathname)) return;
		return loadDraft(params.project, params.name);
	},
	component: NetworkLayout,
	// The tabs read the URL, not the network, so they stay when its read fails.
	errorComponent: (props) => (
		<>
			<NetworkTabs />
			<ErrorPage {...props} />
		</>
	),
});

// /projects/$project/networks/$name/versions/$version/…, whether or not the version loads.
function isEarlierVersion(pathname: string) {
	const [, , , , , versions, version] = pathname.split("/");
	return versions === "versions" && Boolean(version);
}

function NetworkLayout() {
	const { project, name } = Route.useParams();
	useRememberNetwork(project, name);
	// Not the location, which a navigation away moves before this layout's params.
	const earlier = useMatches({
		select: (matches) => isEarlierVersion(matches.at(-1)?.pathname ?? ""),
	});
	const asked = useDraftLock(project, name, !earlier);
	useFollowNetwork(project, name, !earlier);
	return (
		<>
			<NetworkTabs />
			{!earlier && <StaleDraftBand project={project} name={name} />}
			{asked && <Outlet />}
		</>
	);
}
