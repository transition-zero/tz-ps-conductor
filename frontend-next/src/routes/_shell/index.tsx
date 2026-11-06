import { createFileRoute } from "@tanstack/react-router";
import {
	getGetCapabilitiesSuspenseQueryOptions,
	useGetCapabilitiesSuspense,
} from "@/sdk/generated/capabilities/capabilities";

export const Route = createFileRoute("/_shell/")({
	loader: ({ context }) =>
		context.queryClient.ensureQueryData(
			getGetCapabilitiesSuspenseQueryOptions(),
		),
	component: Home,
});

function Home() {
	const { data: capabilities } = useGetCapabilitiesSuspense();
	return (
		<main>
			<h1>Composer</h1>
			<dl>
				{Object.entries(capabilities).map(([name, capability]) => (
					<div key={name}>
						<dt>{name}</dt>
						<dd>{capability.detail}</dd>
					</div>
				))}
			</dl>
		</main>
	);
}
