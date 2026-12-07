import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link, type LinkOptions } from "@tanstack/react-router";
import type {
	DerivedValue,
	DerivedValueCells,
	DerivedValueResult,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useId } from "react";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import { ReadFailed } from "@/features/networks/read-failed";
import { AddCustomStatistic } from "@/features/statistics/add-custom-statistic";
import { CustomStatisticActions } from "@/features/statistics/custom-statistic-actions";
import { cellText, isNotSolved } from "@/features/statistics/derived-values";
import { useDerivedValueResults } from "@/features/statistics/use-derived-value-results";
import { Skeleton } from "@/ui/skeleton";

export interface CustomStatisticsSummaryProps {
	network: Network;
	// Where a statistic too big for a line is read in full.
	link: LinkOptions;
	solved: boolean;
	earlier: boolean;
}

export function CustomStatisticsSummary({
	network,
	link,
	solved,
	earlier,
}: CustomStatisticsSummaryProps) {
	const { t } = useLingui();
	const headingId = useId();
	const saved = network.derived_values ?? [];
	const access = useDraftAccessOf({
		project: network.project,
		name: network.name,
	});
	const edits = !earlier && (access === undefined || access === "writer");
	const actions = !edits
		? undefined
		: (name: string) => (
				<CustomStatisticActions
					network={network}
					statistic={name}
					place="card"
				/>
			);
	let body: ReactNode;
	if (saved.length === 0)
		body = (
			<p className="text-foreground-secondary text-sm">
				{t`No custom statistics`}
			</p>
		);
	else if (!solved)
		body = (
			<List>
				{saved.map((statistic) => (
					<Row
						key={statistic.name}
						statistic={statistic}
						actions={actions?.(statistic.name)}
					/>
				))}
			</List>
		);
	else
		body = (
			<Values
				network={network}
				link={link}
				earlier={earlier}
				actions={actions}
			/>
		);
	return (
		<section aria-labelledby={headingId} className="flex flex-col gap-2">
			<div className="flex min-h-8 items-center justify-between gap-2">
				<h3 id={headingId} className="font-semibold text-sm">
					{t`Custom statistics`}
				</h3>
				{edits && (
					<AddCustomStatistic
						project={network.project}
						name={network.name}
						place="card"
					/>
				)}
			</div>
			{body}
		</section>
	);
}

function Values({
	network,
	link,
	earlier,
	actions,
}: {
	network: Network;
	link: LinkOptions;
	earlier: boolean;
	actions: ((name: string) => ReactNode) | undefined;
}) {
	const { t } = useLingui();
	const saved = network.derived_values ?? [];
	const {
		results,
		computing: measuresComputing,
		refreshing,
		probeFailed,
	} = useDerivedValueResults(network);
	const computing = measuresComputing || refreshing || probeFailed;
	// An earlier version has no actions to keep in place, so it shows nothing until read.
	if (earlier && results.data === undefined) {
		if (isNotSolved(results.error))
			return (
				<p className="text-foreground-secondary text-sm">
					{t`No solve wrote this version's results.`}
				</p>
			);
		if (results.error)
			return (
				<ReadFailed
					title={t`Couldn't read the custom statistics.`}
					error={results.error}
					onRetry={() => void results.refetch()}
				/>
			);
		if (!computing)
			return (
				<div
					role="status"
					aria-label={t`Loading custom statistics`}
					className="flex flex-col gap-2"
				>
					<Skeleton className="h-4 w-full bg-foreground/8" />
					<Skeleton className="h-4 w-4/5 bg-foreground/8" />
				</div>
			);
	}
	const outcomes = new Map(
		(results.data?.derived_values ?? []).map((each) => [each.name, each]),
	);
	// A save that leaves the results key as it was leaves the old outcome under the new text.
	const outcomeOf = ({ name, expression }: DerivedValue) => {
		const outcome = outcomes.get(name);
		return outcome?.expression === expression ? outcome : undefined;
	};
	const failed = results.error && (
		<ReadFailed
			title={t`Couldn't read the custom statistics.`}
			error={results.error}
			onRetry={() => void results.refetch()}
		/>
	);
	let notice: ReactNode = null;
	// No values to show beside the rows.
	let withheld = false;
	// A refetch that says the network is not solved leaves the old data in place.
	if (isNotSolved(results.error)) {
		withheld = true;
		notice = (
			<p className="text-foreground-secondary text-sm">
				{earlier
					? t`No solve wrote this version's results.`
					: t`Solve the network to see its value.`}
			</p>
		);
	} else if (results.data === undefined) {
		if (results.error) {
			withheld = true;
			notice = failed;
		} else if (!computing) {
			withheld = true;
			notice = (
				<div role="status" aria-label={t`Loading custom statistics`}>
					<Skeleton className="h-4 w-40 bg-foreground/8" />
				</div>
			);
		}
	} else notice = failed || null;
	const mayChange =
		computing &&
		[...outcomes.values()].some(
			({ value, problem }) => !problem && value !== null && !hasNoValue(value),
		);
	return (
		<>
			{notice}
			<List>
				{saved.map((statistic) => (
					<Row
						key={statistic.name}
						statistic={statistic}
						actions={actions?.(statistic.name)}
					>
						{!withheld && (
							<Outcome
								unit={statistic.unit ?? ""}
								outcome={outcomeOf(statistic)}
								timesteps={results.data?.timesteps ?? []}
								computing={
									computing ||
									(results.isFetching &&
										outcomes.has(statistic.name) &&
										!outcomeOf(statistic))
								}
								link={link}
							/>
						)}
					</Row>
				))}
			</List>
			{mayChange && (
				<p className="text-foreground-secondary text-xs">
					{t`Values may change while the solve's measures are worked out.`}
				</p>
			)}
		</>
	);
}

// A measure still being worked out answers no rows, or rows with nothing in them.
const hasNoValue = ({ rows }: DerivedValueCells) =>
	rows.every(
		({ total, values }) =>
			total == null && (values ?? []).every((each) => each == null),
	);

function List({ children }: { children: ReactNode }) {
	const { t } = useLingui();
	return (
		<ul
			aria-label={t`Custom statistics`}
			className="flex flex-col divide-y overflow-hidden rounded-lg bg-background text-sm"
		>
			{children}
		</ul>
	);
}

function Row({
	statistic: { name, expression },
	actions,
	children,
}: {
	statistic: DerivedValue;
	actions?: ReactNode;
	children?: ReactNode;
}) {
	return (
		<li className="flex items-center gap-3 px-3 py-2.5">
			<span className="w-1/4 shrink-0 truncate font-medium" title={name}>
				{name}
			</span>
			<code
				className="min-w-0 flex-1 truncate font-mono text-foreground-secondary text-xs"
				title={expression}
			>
				{expression}
			</code>
			<div className="max-w-1/3 shrink-0 text-end tabular-nums">{children}</div>
			{actions}
		</li>
	);
}

function Outcome({
	unit,
	outcome,
	timesteps,
	computing,
	link,
}: {
	unit: string;
	outcome: Pick<DerivedValueResult, "value" | "problem"> | undefined;
	timesteps: readonly string[];
	computing: boolean;
	link: LinkOptions;
}) {
	const { t, i18n } = useLingui();
	const quiet = (text: string) => (
		<span className="text-foreground-secondary">{text}</span>
	);
	const waiting = quiet(t`Still being worked out`);
	if (outcome === undefined) return computing ? waiting : quiet("—");
	const { value, problem } = outcome;
	if (problem)
		return <span className="text-destructive">{problem.message}</span>;
	if (value === null) return quiet("—");
	if (computing && hasNoValue(value)) return waiting;
	const byComponent = value.dimensions.includes("components");
	const overTime = value.dimensions.includes("time");
	if (!byComponent && !overTime) {
		const total = value.rows[0]?.total;
		if (value.rows.length === 0) return quiet("—");
		return (
			<span className="flex items-baseline justify-end gap-1.5">
				<span className="font-semibold">{cellText(i18n, total)}</span>
				{unit !== "" && (
					<span className="text-foreground-secondary text-xs">{unit}</span>
				)}
			</span>
		);
	}
	if (value.rows.length === 0)
		return quiet(byComponent ? t`No component matched` : t`No value`);
	const components = value.rows.length;
	const steps = timesteps.length;
	let words: string;
	if (byComponent && overTime)
		words = t`${plural(components, { one: "# component", other: "# components" })} · ${plural(steps, { one: "# timestep", other: "# timesteps" })}`;
	else if (byComponent)
		words = t`${plural(components, { one: "# component", other: "# components" })}`;
	else words = t`${plural(steps, { one: "# value", other: "# values" })}`;
	return (
		<span className="flex items-baseline justify-end gap-1.5">
			<Link
				{...link}
				className="font-medium text-brand underline-offset-4 hover:underline"
			>
				{words}
			</Link>
			{unit !== "" && (
				<span className="text-foreground-secondary text-xs">{unit}</span>
			)}
		</span>
	);
}
