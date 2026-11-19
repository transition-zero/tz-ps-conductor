import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useState } from "react";
import { ConstraintsCard } from "@/features/networks/constraints-card";
import { ImportedTile } from "@/features/networks/imported-tile";
import { InstalledCapacity } from "@/features/networks/installed-capacity";
import { NetworkCard } from "@/features/networks/network-card";
import { NetworkFacts } from "@/features/networks/network-facts";
import { OverviewHeader } from "@/features/networks/overview-header";
import { VersionHistory } from "@/features/networks/version-history";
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
	const { t } = useLingui();
	// The header keeps its open edits through its own rename, and drops them for
	// another network.
	const [identity, setIdentity] = useState<{
		name: string;
		key: string;
		renamedTo?: string;
	}>({ name, key: name });
	let headerKey = identity.key;
	if (identity.name !== name) {
		headerKey = identity.renamedTo === name ? identity.key : name;
		setIdentity({ name, key: headerKey });
	}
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
				key={`${project}/${headerKey}/${version ?? ""}`}
				network={network}
				readOnly={version !== undefined}
				onRenamed={(to) => setIdentity((was) => ({ ...was, renamedTo: to }))}
			/>
			<div className="flex flex-col items-start gap-4 lg:flex-row">
				<div className="flex w-full min-w-0 flex-1 flex-col gap-4">
					{version === undefined && <ImportedTile network={network} />}
					<NetworkCard network={network} version={version} />
					<ConstraintsCard network={network} version={version} />
					<VersionHistory network={network} version={version} />
				</div>
				<div className="w-full shrink-0 lg:w-96 lg:self-stretch">
					<aside
						aria-label={t`Network at a glance`}
						className="flex flex-col rounded-lg border bg-card p-3 lg:sticky lg:top-4"
					>
						<NetworkFacts
							key={`${project}/${name}/${version ?? ""}`}
							network={network}
							version={version}
						/>
						<InstalledCapacity network={network} version={version} />
					</aside>
				</div>
			</div>
		</div>
	);
}
