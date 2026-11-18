import { useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { OverviewHeader } from "@/features/networks/overview-header";
import { isApiNotFound } from "@/lib/errors";

export function networkOverviewQueryOptions(
	project: string,
	name: string,
	version?: string,
) {
	return getGetNetworkQueryOptions(
		project,
		name,
		version === undefined ? undefined : { version },
	);
}

export function NetworkOverview({
	project,
	name,
	version,
}: {
	project: string;
	name: string;
	version?: string;
}) {
	const { data: network, error } = useQuery(
		networkOverviewQueryOptions(project, name, version),
	);
	if (isApiNotFound(error)) throw notFound();
	if (network === undefined) {
		if (error) throw error;
		return null;
	}
	return (
		<div className="mx-auto flex w-full max-w-310 flex-col gap-5 px-4 pt-8 pb-28">
			<OverviewHeader
				key={`${project}/${name}/${version ?? ""}`}
				network={network}
				readOnly={version !== undefined}
			/>
			<div className="flex flex-col items-start gap-4 lg:flex-row">
				<div className="flex w-full min-w-0 flex-1 flex-col gap-4" />
				<div className="w-full shrink-0 lg:w-96 lg:self-stretch" />
			</div>
		</div>
	);
}
