import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { DataGridHandle } from "@/components/data-grid";
import { ReadFailed } from "@/features/networks/read-failed";
import { useNetworkVersions } from "@/features/networks/use-network-versions";
import { statisticsLink } from "@/features/shell/tab-links";
import { useReadOnlyVersion } from "@/features/shell/use-read-only-version";
import { BuiltInTable } from "@/features/statistics/built-in-table";
import { CustomStatisticsSummary } from "@/features/statistics/custom-statistics-summary";
import { ResultsExpired } from "@/features/statistics/results-expired";
import { useBuiltInStatistics } from "@/features/statistics/use-built-in-statistics";
import {
	takeReturnFocus,
	useReturnFocus,
} from "@/features/statistics/use-return-focus";
import { cardGroupings, keyLabel } from "@/features/statistics/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/ui/card";
import { ArrowRight, Download } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

export interface StatisticsCardProps {
	network: Network;
	// An earlier version, read only; the current one when undefined.
	version?: string;
}

export function StatisticsCard({ network, version }: StatisticsCardProps) {
	const { t, i18n } = useLingui();
	const { project, name } = network;
	const earlier = version !== undefined;
	const [asked, setAsked] = useState<string>();
	const built = useBuiltInStatistics(network, { group: asked });
	const ready = built.stage === "ready" ? built : undefined;
	const solve = useQuery({
		...getGetRunQueryOptions(network.results_run_id ?? ""),
		enabled: network.results_run_id != null && !earlier,
	});
	const versions = useNetworkVersions(project, name);
	const readOnly = useReadOnlyVersion();
	const grid = useRef<DataGridHandle>(null);
	const openTable = useRef<HTMLAnchorElement>(null);
	// Add is only on the tab, so the focus it would take after a delete or a discard
	// comes here.
	const request = useReturnFocus((state) => state.request);
	useEffect(() => {
		if (
			request?.kind !== "add" ||
			request.project !== project ||
			request.network !== name
		)
			return;
		takeReturnFocus(openTable.current, request);
	}, [request, project, name]);

	const link = statisticsLink(project, name, version ?? null, ready?.shown);
	const fileVersion =
		earlier && readOnly !== null ? `-v${readOnly.version_number}` : "";

	let subtitle: string | null = null;
	if (earlier) {
		if (readOnly !== null)
			subtitle = t`v${i18n.number(readOnly.version_number)} · read only`;
	} else if (solve.data !== undefined) {
		const at = solve.data.finished_at ?? solve.data.started_at;
		const number = versions.data?.items.find(
			(each) => each.version_id === solve.data?.output_version_id,
		)?.version_number;
		subtitle = [
			number === undefined
				? t`From the solve`
				: t`From the solve of v${i18n.number(number)}`,
			...(at
				? [i18n.date(at, { dateStyle: "medium", timeStyle: "short" })]
				: []),
		].join(" · ");
	}

	const skeleton = (
		<div
			role="status"
			aria-label={t`Loading statistics`}
			className="flex flex-col gap-2.5 px-3.5 py-3"
		>
			<Skeleton className="h-3 w-full bg-foreground/8" />
			<Skeleton className="h-3 w-11/12 bg-foreground/8" />
			<Skeleton className="h-3 w-full bg-foreground/8" />
			<Skeleton className="h-3 w-2/3 bg-foreground/8" />
		</div>
	);
	const summary = (solved: boolean) => (
		<CustomStatisticsSummary
			network={network}
			link={link}
			solved={solved}
			earlier={earlier}
		/>
	);

	let body: ReactNode;
	if (built.stage === "unsolved")
		body = (
			<CardContent className="flex flex-col gap-4">
				<p>
					{earlier
						? t`No solve wrote this version's results.`
						: t`This version has no solve yet. Its statistics show once it is solved.`}
				</p>
			</CardContent>
		);
	else if (built.stage === "loading") body = skeleton;
	else if (built.stage === "failed")
		body = (
			<CardContent className="flex flex-col gap-4">
				<ReadFailed
					title={t`Couldn't read the statistics.`}
					error={built.error}
					onRetry={built.retry}
				/>
			</CardContent>
		);
	else if (built.stage === "unavailable")
		body = (
			<CardContent className="flex flex-col gap-4">
				<div className="flex flex-col gap-1">
					<p>
						{t`Built-in statistics need run values, which this server does not keep.`}
					</p>
					<p className="text-foreground-secondary text-sm">{built.detail}</p>
				</div>
			</CardContent>
		);
	else {
		const { view, notes, updating, measureKeys, shown } = built;
		let table: ReactNode;
		if (view.kind === "expired")
			table = <ResultsExpired error={view.error} earlier={earlier} />;
		else if (view.kind === "failed")
			table = (
				<ReadFailed
					title={t`Couldn't read the statistics.`}
					error={view.error}
					onRetry={view.retry}
				/>
			);
		else if (view.kind === "loading") table = skeleton;
		else
			table = (
				<div
					aria-busy={updating}
					className={cn("transition-opacity", updating && "opacity-60")}
				>
					<BuiltInTable
						ref={grid}
						measures={view.measures}
						runId={built.runId}
						framework={network.framework}
						className="h-72"
					/>
				</div>
			);
		body = (
			<CardContent className="flex flex-col gap-4">
				<div className="flex flex-wrap items-center gap-2">
					<span
						aria-hidden="true"
						className="text-foreground-secondary text-xs"
					>
						{t`Group by`}
					</span>
					<ToggleGroup
						size="xs"
						className="max-w-full flex-wrap"
						aria-label={t`Group by`}
						value={[shown]}
						onValueChange={(next) => {
							const [chosen] = next;
							if (chosen !== undefined) setAsked(chosen);
						}}
					>
						{cardGroupings(measureKeys).map((each) => (
							<ToggleGroupItem key={each} value={each}>
								{keyLabel(i18n, each)}
							</ToggleGroupItem>
						))}
					</ToggleGroup>
				</div>
				<div className="flex flex-col gap-2">
					<div
						role="status"
						aria-label={t`Table status`}
						className="flex flex-col gap-1 text-foreground-secondary text-sm empty:sr-only"
					>
						{notes.map(({ text, retry }) => (
							<p key={text} className="flex flex-wrap items-center gap-x-2">
								{text}
								{retry && (
									<Button variant="link" size="xs" onClick={retry}>
										{t`Try again`}
									</Button>
								)}
							</p>
						))}
					</div>
					{table}
				</div>
			</CardContent>
		);
	}

	return (
		<CardShell
			subtitle={subtitle}
			actions={
				<>
					{ready !== undefined && (
						<Button
							variant="outline"
							size="sm"
							disabled={!ready.exportable}
							onClick={() =>
								grid.current?.exportCsv({
									fileName: `${name}${fileVersion}-statistics-by-${ready.shown}`,
									allColumns: true,
								})
							}
						>
							<Download data-icon="inline-start" />
							{t`Export CSV`}
						</Button>
					)}
					<Link
						ref={openTable}
						{...link}
						className="inline-flex items-center gap-1 whitespace-nowrap px-1.5 font-medium text-brand text-sm underline-offset-4 hover:underline"
					>
						{t`Open table`}
						<ArrowRight className="size-3.5" />
					</Link>
				</>
			}
		>
			{body}
			{(network.derived_values ?? []).length > 0 && (
				<CardContent className="pt-0">
					{summary(built.stage !== "unsolved")}
				</CardContent>
			)}
		</CardShell>
	);
}

function CardShell({
	subtitle,
	actions,
	children,
}: {
	subtitle: string | null;
	actions?: ReactNode;
	children: ReactNode;
}) {
	const { t } = useLingui();
	return (
		<Card aria-label={t`Statistics`}>
			<CardHeader className="h-auto min-h-10 flex-wrap py-2">
				<div className="flex min-w-0 flex-col">
					<CardTitle>{t`Statistics`}</CardTitle>
					{subtitle !== null && (
						<CardDescription className="text-xs">{subtitle}</CardDescription>
					)}
				</div>
				{actions && <CardAction className="gap-2">{actions}</CardAction>}
			</CardHeader>
			{children}
		</Card>
	);
}
