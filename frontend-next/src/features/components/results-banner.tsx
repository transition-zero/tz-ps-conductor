import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { ComponentOutputsStatus } from "@tz-ps-conductor/sdk/generated/model";
import { getListNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useState } from "react";
import { keepsNetworkHistory } from "@/features/shell/keeps-history";
import { InfoIcon } from "@/ui/icons";

export interface ResultsBannerProps {
	project: string;
	name: string;
	type: string;
	current: string | null | undefined;
	status: ComponentOutputsStatus | undefined;
}

// Where this version holds no solve and an earlier one does, so the empty outputs say
// where the numbers are.
export function ResultsBanner({
	project,
	name,
	type,
	current,
	status,
}: ResultsBannerProps) {
	const { t, i18n } = useLingui();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const looking =
		status !== undefined &&
		status !== "succeeded" &&
		keepsNetworkHistory(capabilities.data);
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(project, name),
		enabled: looking,
	});
	const items = versions.data?.items ?? [];
	const at = items.findIndex((each) => each.version_id === current);
	const currentVersion = items[at];
	// A history read before the rows' version landed is read once more.
	const missing =
		looking && versions.data !== undefined && at < 0 ? current : undefined;
	const [reread, setReread] = useState<string | null>();
	const { refetch } = versions;
	useEffect(() => {
		if (missing === undefined || missing === reread) return;
		setReread(missing);
		void refetch();
	}, [missing, reread, refetch]);
	const solvedVersion = items
		.slice(0, Math.max(at, 0))
		.filter((each) => each.status === "succeeded")
		.at(-1);
	if (!looking || currentVersion === undefined || solvedVersion === undefined) {
		return null;
	}
	const solvedNumber = i18n.number(solvedVersion.version_number);
	const currentNumber = i18n.number(currentVersion.version_number);
	return (
		<div
			role="status"
			className="flex min-h-10 shrink-0 items-center gap-2.5 border-b bg-brand-soft px-4 py-2 text-sm"
		>
			<InfoIcon className="size-4 shrink-0 text-brand" />
			<span className="min-w-0 flex-1">
				{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
				{status === "not_run" ? (
					<Trans>
						Results are for <strong>v{solvedNumber}</strong>, the last version
						with results. v{currentNumber} has not been solved.
					</Trans>
				) : (
					<Trans>
						Results are for <strong>v{solvedNumber}</strong>, the last version
						with results. v{currentNumber} holds no results.
					</Trans>
				)}
				{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
			</span>
			<Link
				to="/projects/$project/networks/$name/versions/$version/components/$type"
				params={{ project, name, version: solvedVersion.version_id, type }}
				className="shrink-0 text-sm font-medium whitespace-nowrap text-brand underline-offset-4 hover:underline"
			>
				{t`Open v${solvedNumber}`}
			</Link>
		</div>
	);
}
