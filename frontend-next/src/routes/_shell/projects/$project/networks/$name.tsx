import { createFileRoute, Outlet } from "@tanstack/react-router";
import { loadNetwork } from "@/features/shell/load";
import { NetworkTabs } from "@/features/shell/network-tabs";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name",
)({
	loader: ({ context, params }) =>
		loadNetwork(context.queryClient, params.project, params.name),
	component: NetworkLayout,
});

function NetworkLayout() {
	return (
		<>
			<NetworkTabs />
			<Outlet />
		</>
	);
}
