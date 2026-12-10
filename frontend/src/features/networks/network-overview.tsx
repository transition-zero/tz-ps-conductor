import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { useState } from "react";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { SEEDED_AT } from "@/features/networks/constants";
import { ConstraintsCard } from "@/features/networks/constraints-card";
import { ImportedTile } from "@/features/networks/imported-tile";
import { InstalledCapacity } from "@/features/networks/installed-capacity";
import { NetworkCard } from "@/features/networks/network-card";
import { NetworkFacts } from "@/features/networks/network-facts";
import { OverviewHeader } from "@/features/networks/overview-header";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { VersionHistory } from "@/features/networks/version-history";
import { StatisticsCard } from "@/features/statistics/statistics-card";
import { isApiNotFound } from "@/lib/errors";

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
	const {
		data: network,
		error,
		dataUpdatedAt,
	} = useQuery(networkOverviewQueryOptions(project, name, version));
	const access = useDraftAccess();
	if (isApiNotFound(error)) throw notFound();
	// A seed is no proof of what the network now holds, so a failed read of one is an error.
	if (error && (network === undefined || dataUpdatedAt === SEEDED_AT))
		throw error;
	if (network === undefined) return null;
	return (
		<div className="mx-auto flex w-full max-w-310 flex-col gap-5 px-4 pt-8 pb-28">
			<OverviewHeader
				// A tab that stops writing drops what it was typing.
				key={`${project}/${headerKey}/${version ?? ""}/${access === "writer"}`}
				network={network}
				readOnly={access !== "writer"}
				onRenamed={(to) => setIdentity((was) => ({ ...was, renamedTo: to }))}
			/>
			<div className="flex flex-col items-start gap-4 lg:flex-row">
				<div className="flex w-full min-w-0 flex-1 flex-col gap-4">
					{version === undefined && <ImportedTile network={network} />}
					<NetworkCard network={network} version={version} />
					<StatisticsCard
						key={`${project}/${name}/${version ?? ""}/${network.results_run_id}`}
						network={network}
						version={version}
					/>
					<ConstraintsCard network={network} version={version} />
					<VersionHistory network={network} version={version} />
				</div>
				<div className="w-full shrink-0 lg:w-96 lg:self-stretch">
					{/* top-16 clears the 3rem top bar, the only part of the shell that sticks here. */}
					<aside
						aria-label={t`Network at a glance`}
						className="flex flex-col rounded-xl border border-transparent bg-card p-3 lg:sticky lg:top-16"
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
