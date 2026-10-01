import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import {
	getGetNetworkSuspenseQueryOptions,
	getListNetworkVersionsQueryOptions,
} from "#/sdk/generated/networks/networks";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { NetworkActions } from "./network-actions";
import { NetworkVersion } from "./network-version";

export async function loadNetworkPage(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<void> {
	try {
		await queryClient.ensureQueryData(
			getGetNetworkSuspenseQueryOptions(project, name),
		);
		void queryClient.prefetchQuery(
			getListNetworkVersionsQueryOptions(project, name),
		);
	} catch (error) {
		throw notFoundFrom(error, { project, network: name });
	}
}

export function NetworkPage({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { data: network } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, name),
	);

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{network.name}</PageHeaderTitle>
					<PageHeaderSubtitle className="flex items-center gap-2">
						<Badge
							variant="outline"
							render={
								<Link
									to="/frameworks/$framework"
									params={{ framework: network.framework }}
								/>
							}
						>
							{network.framework}
						</Badge>
						<NetworkVersion network={network} />
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<NetworkActions
						project={project}
						name={name}
						trigger={
							<Button
								variant="outline"
								size="icon-lg"
								aria-label="Network actions"
							/>
						}
					/>
				</PageHeaderActions>
			</PageHeader>
		</div>
	);
}
