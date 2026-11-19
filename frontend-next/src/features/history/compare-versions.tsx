import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, linkOptions } from "@tanstack/react-router";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model";
import { getCompareNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useId, useMemo, useState } from "react";
import { CompareTable } from "@/features/history/compare-table";
import {
	COMPARE_BASE,
	COMPARE_GRID,
	COMPARE_VALUE,
} from "@/features/history/constants";
import { useCompareFramework } from "@/features/history/use-compare-framework";
import {
	countChanges,
	type Pair,
	sectionGroups,
} from "@/features/history/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { useNetworkStatusLabels } from "@/features/networks/use-network-status-labels";
import { isRetired } from "@/features/networks/utils";
import {
	type VersionHistoryPick,
	VersionHistoryToken,
} from "@/features/networks/version-history";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card, CardHeader, CardTitle } from "@/ui/card";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@/ui/empty";
import { Skeleton } from "@/ui/skeleton";

function Readout({
	project,
	name,
	pick,
	version,
	current,
	loading,
}: {
	project: string;
	name: string;
	pick: VersionHistoryPick;
	version: NetworkVersion | undefined;
	current: boolean;
	loading: boolean;
}) {
	const { t, i18n } = useLingui();
	const side = pick === "A" ? t`Base` : t`Compare`;
	const number = version && t`v${i18n.number(version.version_number)}`;
	const status = version?.status ?? "not_run";
	const described = useId();
	const words = useNetworkStatusLabels();
	return (
		<div className={cn(COMPARE_VALUE, pick === "A" && COMPARE_BASE)}>
			<dt className="mb-0.5 text-xs font-medium text-muted-foreground">
				{side}
			</dt>
			<dd className="flex h-6.5 min-w-0 items-center gap-2 text-sm">
				{loading ? (
					<Skeleton className="h-4 w-28 bg-foreground/8" />
				) : version === undefined ? (
					<span className="text-muted-foreground">{t`Not picked`}</span>
				) : (
					<>
						<VersionHistoryToken pick={pick} status={status} />
						<Link
							{...(current
								? linkOptions({
										to: "/projects/$project/networks/$name",
										params: { project, name },
									})
								: linkOptions({
										to: "/projects/$project/networks/$name/versions/$version",
										params: { project, name, version: version.version_id },
									}))}
							aria-label={t`Open ${name} ${number}`}
							aria-describedby={described}
							className="flex min-w-0 items-center gap-1.5 font-medium text-brand underline-offset-4 hover:underline focus-visible:underline"
						>
							<span className="truncate font-normal">{name}</span>
							<span className="shrink-0 font-semibold tabular-nums">
								{number}
							</span>
						</Link>
						<span id={described} hidden>
							{words[status]}
						</span>
					</>
				)}
			</dd>
		</div>
	);
}

// Two versions' ids name the same comparison for good.
export function compareVersionsQueryOptions(
	project: string,
	name: string,
	from: string,
	to: string,
) {
	return {
		...getCompareNetworkVersionsQueryOptions(project, name, { from, to }),
		staleTime: "static" as const,
	};
}

export function CompareVersionsFailed({
	title,
	error,
	onRetry,
}: {
	title: string;
	error: unknown;
	onRetry: () => void;
}) {
	return (
		<div className="flex flex-col gap-1 px-5 py-4">
			<p className="font-medium">{title}</p>
			<ReadFailed error={error} onRetry={onRetry} />
		</div>
	);
}

export function CompareVersions({
	project,
	name,
	items,
	current,
	pair,
	error,
	onRetry,
	onPickAgain,
	listFailed,
}: {
	project: string;
	name: string;
	items: readonly NetworkVersion[] | undefined;
	current: string | undefined;
	pair: Pair;
	error: unknown;
	onRetry: () => void;
	onPickAgain: () => void;
	listFailed: boolean;
}) {
	const { t } = useLingui();
	const title = useId();
	const find = (id: string | null) =>
		items?.find((item) => item.version_id === id);
	const picked = pair.from !== null && pair.to !== null;
	const loading = items === undefined && !listFailed;
	const comparison = useQuery({
		...compareVersionsQueryOptions(
			project,
			name,
			pair.from ?? "",
			pair.to ?? "",
		),
		enabled: picked,
	});
	const shown = picked ? comparison.data : undefined;
	const registry = useCompareFramework(project, name, shown);
	const sections = useMemo(
		() => (shown === undefined ? [] : sectionGroups(shown)),
		[shown],
	);
	// Kept across pairs, so an open attribute stays open while the next pair reads.
	const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
	const toggle = (key: string) =>
		setOpen((before) => {
			const next = new Set(before);
			if (!next.delete(key)) next.add(key);
			return next;
		});
	const changes =
		picked && comparison.data !== undefined
			? countChanges(comparison.data, sections)
			: 0;
	return (
		<Card
			aria-labelledby={title}
			aria-busy={
				!error &&
				(loading ||
					(picked &&
						(comparison.isPending || (registry.pending && !registry.error))))
			}
			className="min-h-105 min-w-0 flex-1"
		>
			<CardHeader className="h-14 justify-start gap-2 ps-4 pe-5">
				<CardTitle id={title} className="text-base">
					{t`Compare versions`}
				</CardTitle>
				{changes > 0 && (
					<span className="text-sm text-muted-foreground tabular-nums">
						{t`${plural(changes, { one: "# change", other: "# changes" })}`}
					</span>
				)}
			</CardHeader>
			<dl className={cn(COMPARE_GRID, "items-end border-b px-5 py-2")}>
				{(["A", "B"] as const).map((pick) => {
					const id = pick === "A" ? pair.from : pair.to;
					return (
						<Readout
							key={pick}
							project={project}
							name={name}
							pick={pick}
							version={find(id)}
							current={id === current}
							loading={loading}
						/>
					);
				})}
			</dl>
			{error ? (
				<ReadFailed error={error} onRetry={onRetry} className="px-5 py-4" />
			) : !picked ? (
				items !== undefined && (
					<Empty className="flex-none gap-1 py-16">
						<EmptyHeader className="gap-1">
							<EmptyTitle className="font-semibold">
								{items.length === 1
									? t`This network has one version`
									: t`Pick two versions to compare`}
							</EmptyTitle>
							<EmptyDescription>
								{items.length === 1
									? t`Save a change or solve it to compare.`
									: t`Click two versions in Version history on the left.`}
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				)
			) : isRetired(comparison.error) ? (
				<Empty className="flex-none gap-3 py-16">
					<EmptyHeader className="gap-1">
						<EmptyTitle className="font-semibold">
							{t`One of these versions no longer exists.`}
						</EmptyTitle>
					</EmptyHeader>
					<EmptyContent>
						<Button variant="outline" size="sm" onClick={onPickAgain}>
							{t`Pick again`}
						</Button>
					</EmptyContent>
				</Empty>
			) : comparison.isError ? (
				<CompareVersionsFailed
					title={t`The comparison could not be read.`}
					error={comparison.error}
					onRetry={() => void comparison.refetch()}
				/>
			) : registry.error ? (
				<CompareVersionsFailed
					title={t`The component types could not be read.`}
					error={registry.error}
					onRetry={registry.retry}
				/>
			) : (
				shown !== undefined &&
				!registry.pending && (
					<CompareTable
						project={project}
						name={name}
						comparison={shown}
						sections={sections}
						current={current}
						declared={registry.declared}
						fieldsOf={registry.fieldsOf}
						open={open}
						onToggle={toggle}
					/>
				)
			)}
		</Card>
	);
}
