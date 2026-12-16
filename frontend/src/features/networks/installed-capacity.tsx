import { useLingui } from "@lingui/react/macro";
import { useQueries } from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type {
	ComponentBody,
	ComponentPage,
	FrameworkFigures,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkFiguresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useState } from "react";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRefreshRetired } from "@/features/networks/use-refresh-retired";
import { useRefreshUnfilled } from "@/features/networks/use-refresh-unfilled";
import { calmColour, cssColour } from "@/features/networks/utils";
import { tabLinks } from "@/features/shell/tab-links";
import type {
	OtherRows,
	StoredFigure,
} from "@/features/visualisation/stored-figure";
import { findStoredFigure } from "@/features/visualisation/stored-figure";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { ArrowRight, ChevronDownIcon, ChevronRightIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const SHOWN = 5;
/** The grouped figures this section draws, by name: the server sends no words. */
const INSTALLED_CAPACITY = new Set([
	"installed_generator_capacity_by_carrier",
	"installed_storage_capacity_by_carrier",
]);
const NO_COLOUR = "#8b8b95";
const MORE_COLOUR = "var(--color-border-strong)";

type Part = {
	key: string;
	label: string;
	colour: string;
	mw: number;
	more?: boolean;
};

function colourOf(value: unknown) {
	return calmColour(cssColour(value) ?? NO_COLOUR);
}

function text(value: unknown) {
	return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The two grouped figures the version holds, added by carrier. Each figure's rows were
 * worked out by the write that produced them.
 */
function sumByCarrier(
	stored: StoredFigure[],
	carriers: ComponentBody[],
): { parts: Part[]; dropped: OtherRows } {
	// A null key is the group whose components name no carrier, which decision 28 of #2801
	// keeps apart from a carrier named "".
	const totals = new Map<string | null, number>();
	let dropped: OtherRows = { count: 0, value: 0 };
	for (const figure of stored) {
		for (const row of figure.rows ?? []) {
			if (row.value <= 0) continue;
			totals.set(row.key, (totals.get(row.key) ?? 0) + row.value);
		}
		if (figure.otherRows)
			dropped = {
				count: dropped.count + figure.otherRows.count,
				value: dropped.value + figure.otherRows.value,
			};
	}
	const byName = new Map(carriers.map((each) => [each.name, each]));
	const parts = [...totals]
		.map(([carrier, mw]) => {
			const known = carrier === null ? undefined : byName.get(carrier);
			return {
				key: carrier === null ? "carrier-none" : `carrier:${carrier}`,
				label: text(known?.nice_name) ?? (carrier || "—"),
				colour: colourOf(known?.color),
				mw,
			};
		})
		.sort((left, right) => right.mw - left.mw);
	return { parts, dropped };
}

export function InstalledCapacity({
	network,
	version,
}: {
	network: Network;
	version?: string;
}) {
	const { t, i18n } = useLingui();
	const [expanded, setExpanded] = useState(false);
	const { project, name, framework } = network;
	const counts = network.component_counts ?? {};
	const shown =
		framework.toLowerCase() === "pypsa" &&
		(counts.generators ?? 0) + (counts.storage_units ?? 0) > 0;
	const pinned = version ?? network.version_id;
	const params = pinned == null ? undefined : { version: pinned };
	// The carriers alone: a figure's rows carry the capacity, and this reads the colour
	// and the words each carrier holds for itself.
	const reads = useQueries({
		queries: [
			{
				...getListComponentsQueryOptions(project, name, "carriers", params),
				enabled: shown,
			},
			{
				...getGetFrameworkFiguresQueryOptions(framework),
				enabled: shown,
			},
		],
	});
	const refreshing = useRefreshRetired(
		project,
		name,
		version === undefined,
		...reads.map((read) => read.error),
	);
	const gone = reads.find(
		(read) =>
			isApiNotFound(read.error) &&
			problemOf(read.error)?.type === "/problems/network-not-found",
	);
	const [carriers, declared] = [
		reads[0]?.data as ComponentPage | undefined,
		reads[1]?.data as FrameworkFigures | undefined,
	];
	const loaded = carriers !== undefined && declared !== undefined;
	const stored = loaded
		? declared.figures
				.filter((figure) => INSTALLED_CAPACITY.has(figure.name))
				.map((figure) => findStoredFigure(network, figure))
		: [];
	// Decision 30 of #2801: the three states a reader tells apart. A number from part of
	// the pair is no headline, so each of these hides the total as well as saying why.
	const held = stored.filter(
		(figure): figure is StoredFigure => figure !== null,
	);
	const unfilled =
		loaded &&
		(stored.some((figure) => figure === null) ||
			held.some((figure) => figure.isFillable));
	useRefreshUnfilled(project, name, version, shown && unfilled);
	if (gone) throw notFound();
	if (!shown) return null;

	const failed = refreshing ? [] : reads.filter((query) => query.isError);
	const refused =
		!unfilled && loaded && held.some((figure) => figure.value === null);
	// An empty figure keeps the section hidden, as a network with no capacity always has:
	// decision 30's third sentence would be a state the epic's design does not draw.
	const explained = unfilled || refused;
	const { parts, dropped } =
		loaded && failed.length === 0
			? sumByCarrier(
					stored.filter((figure): figure is StoredFigure => figure !== null),
					carriers.items,
				)
			: { parts: [], dropped: { count: 0, value: 0 } };
	// What the bar draws, which is the denominator of each part's share of it.
	const drawnMw =
		parts.reduce((sum, part) => sum + part.mw, 0) + Math.max(dropped.value, 0);
	// The headline is each figure's own stored value, which sums every cell the write
	// read, negative ones included. The bar leaves a carrier of zero or less out, so the
	// two can differ: a storage unit of -20 MW beside a 100 MW generator draws a 100 MW
	// bar under an 80 MW headline.
	const total = held.reduce((sum, figure) => sum + (figure.value ?? 0), 0);
	if (failed.length === 0 && loaded && !explained && drawnMw === 0) return null;

	const power = (mw: number) =>
		mw >= 1000
			? t`${i18n.number(mw / 1000, { maximumFractionDigits: 1 })} GW`
			: t`${i18n.number(Math.round(mw))} MW`;
	const tip = (part: Part) => {
		const amount = power(part.mw);
		const label = part.label;
		return t`${label} · ${amount}`;
	};
	// What the row cap of the stored figure dropped joins the tail this bar already folds.
	// A tail of one named carrier is shown by name, and the rows the cap dropped have no
	// names, so they stay folded even when the tail is expanded.
	const lone = parts.length === SHOWN + 1 && dropped.count === 0;
	const listed = expanded || lone ? parts : parts.slice(0, SHOWN);
	const folded = parts.slice(listed.length);
	const restMw =
		folded.reduce((sum, part) => sum + part.mw, 0) + Math.max(dropped.value, 0);
	const restCount = folded.length + dropped.count;
	const drawn: Part[] =
		restMw > 0
			? [
					...listed,
					{
						key: "more",
						label: t`${i18n.number(restCount)} more`,
						colour: MORE_COLOUR,
						mw: restMw,
						more: true,
					},
				]
			: listed;
	const expandable = !expanded && folded.length > 0;

	let body = null;
	if (failed.length > 0)
		body = (
			<ReadFailed
				error={failed[0]?.error}
				onRetry={() => {
					for (const query of failed) void query.refetch();
				}}
				className="mt-2.5 px-2"
			/>
		);
	else if (loaded && unfilled)
		body = (
			<p role="status" className="mx-2 mt-2.5 text-muted-foreground text-sm">
				{t`Installed capacity is not worked out yet. A background job is filling it.`}
			</p>
		);
	else if (refused)
		body = (
			<p role="status" className="mx-2 mt-2.5 text-muted-foreground text-sm">
				{t`Installed capacity could not be worked out for this version.`}
			</p>
		);
	else if (!loaded)
		body = (
			<div
				role="status"
				aria-label={t`Loading installed capacity`}
				className="mx-2 mt-2.5 flex flex-col gap-2"
			>
				<Skeleton className="h-2 w-full rounded-full bg-foreground/8" />
				<Skeleton className="h-4 w-3/4 bg-foreground/8" />
				<Skeleton className="h-4 w-2/3 bg-foreground/8" />
				<Skeleton className="h-4 w-1/2 bg-foreground/8" />
			</div>
		);
	else
		body = (
			<>
				<div
					aria-hidden
					className="mx-2 mt-2.5 flex h-2 gap-px overflow-hidden rounded-full"
				>
					{drawn.map((part) => (
						<span
							key={part.key}
							title={tip(part)}
							style={{
								flexGrow: (part.mw / drawnMw) * 100,
								backgroundColor: part.colour,
							}}
						/>
					))}
				</div>
				<ul
					aria-label={t`Installed capacity by carrier`}
					className="mt-2 flex flex-col"
				>
					{drawn.map((part) => {
						const row = (
							<>
								<span
									aria-hidden
									className="h-3 w-0.75 shrink-0 rounded-full"
									style={{ backgroundColor: part.colour }}
								/>
								<span
									className={cn(
										"min-w-0 truncate",
										part.more
											? "text-muted-foreground"
											: "text-foreground-secondary",
									)}
								>
									{part.label}
								</span>
								{part.more && expandable && (
									<ChevronRightIcon
										aria-hidden
										className="size-3.5 shrink-0 text-muted-foreground"
									/>
								)}
								<span className="ms-auto text-foreground tabular-nums">
									{power(part.mw)}
								</span>
								<span className="w-9 text-end text-muted-foreground tabular-nums">
									{i18n.number(part.mw / drawnMw, {
										style: "percent",
										maximumFractionDigits: 0,
									})}
								</span>
							</>
						);
						return part.more && expandable ? (
							<li key={part.key}>
								<button
									type="button"
									aria-expanded={false}
									onClick={() => setExpanded(true)}
									className="flex w-full items-center gap-2 rounded-lg px-2 py-1.25 text-start text-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
								>
									{row}
								</button>
							</li>
						) : (
							<li
								key={part.key}
								className="flex items-center gap-2 rounded-lg px-2 py-1.25 text-sm"
							>
								{row}
							</li>
						);
					})}
				</ul>
				{expanded && (
					<button
						type="button"
						aria-expanded
						onClick={() => setExpanded(false)}
						className="mx-2 mt-1 inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
					>
						<ChevronDownIcon aria-hidden className="size-3.5" />
						{t`Show fewer`}
					</button>
				)}
			</>
		);

	return (
		<>
			<div aria-hidden className="-mx-3 mt-4 border-t" />
			<section className="mt-3 px-1">
				<div className="flex items-baseline gap-2 px-2">
					<h3 className="text-sm font-semibold text-foreground">
						{t`Installed capacity`}
					</h3>
					{loaded && failed.length === 0 && !explained && (
						<span className="text-sm text-foreground-secondary tabular-nums">
							{power(total)}
						</span>
					)}
					<Link
						{...tabLinks(project, name, version ?? null).visualisation}
						className="ms-auto inline-flex items-center gap-1 text-sm font-medium text-brand underline-offset-4 hover:underline"
					>
						{t`Visualisation`}
						<ArrowRight className="size-3.5" />
					</Link>
				</div>
				{body}
			</section>
		</>
	);
}
