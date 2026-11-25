import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/ui/button";

function useVersionNumber(project: string, name: string, run: Run) {
	const versionId = run.network?.version_id ?? "";
	return useQuery({
		...getGetNetworkVersionQueryOptions(project, name, versionId),
		enabled: versionId !== "",
	}).data?.version_number;
}

export function EarlierRun({
	project,
	name,
	run,
	latest,
}: {
	project: string;
	name: string;
	run: Run;
	latest: Run;
}) {
	const { t, i18n } = useLingui();
	const shown = useVersionNumber(project, name, run);
	const newest = useVersionNumber(project, name, latest);
	return (
		<div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-2 rounded-lg bg-accent px-3 py-2.5 text-sm text-foreground-secondary">
			<p>
				{shown === undefined || newest === undefined
					? t`An earlier run.`
					: t`An earlier run, of v${i18n.number(shown)}. The latest run is of v${i18n.number(newest)}.`}
			</p>
			<Link
				to="/projects/$project/networks/$name/solve"
				params={{ project, name }}
				className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
			>
				{t`Show the latest run`}
			</Link>
		</div>
	);
}
