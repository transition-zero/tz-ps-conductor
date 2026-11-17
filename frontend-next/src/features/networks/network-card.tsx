import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Network } from "@tz-ps-composer/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import { ReadFailed } from "@/features/networks/read-failed";
import { tabLinks } from "@/features/shell/tab-links";
import {
	Card,
	CardAction,
	CardContent,
	CardHeader,
	CardTitle,
} from "@/ui/card";
import { ArrowRight } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

export function NetworkCard({
	network,
	version,
}: {
	network: Network;
	version?: string;
}) {
	const { t } = useLingui();
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	if (
		types.data !== undefined &&
		!types.data.items.some((type) => type.url_token === "buses")
	)
		return null;
	const counts = network.component_counts ?? {};
	const buses = counts.buses ?? 0;
	const branches =
		(counts.lines ?? 0) + (counts.links ?? 0) + (counts.transformers ?? 0);
	const { map } = tabLinks(network.project, network.name, version ?? null);

	return (
		<Card>
			<CardHeader>
				<CardTitle>{t`Network`}</CardTitle>
				<CardAction>
					<Link
						{...map}
						className="inline-flex items-center gap-1 text-sm font-medium whitespace-nowrap text-brand underline-offset-4 hover:underline"
					>
						{t`Open map`}
						<ArrowRight className="size-3.5" />
					</Link>
				</CardAction>
			</CardHeader>
			<CardContent className="flex min-h-32 flex-col items-center justify-center gap-1 text-center">
				{types.isError ? (
					<ReadFailed
						error={types.error}
						onRetry={() => void types.refetch()}
						className="items-center"
					/>
				) : types.data === undefined ? (
					<Skeleton className="h-5 w-48" />
				) : buses === 0 ? (
					<>
						<p className="text-sm text-foreground">{t`No buses yet.`}</p>
						<p className="text-sm text-muted-foreground">
							{t`Add one in Components.`}
						</p>
					</>
				) : (
					<p className="text-sm text-foreground-secondary tabular-nums">
						{t`${plural(buses, { one: "# bus", other: "# buses" })} · ${plural(branches, { one: "# branch", other: "# branches" })}`}
					</p>
				)}
			</CardContent>
		</Card>
	);
}
