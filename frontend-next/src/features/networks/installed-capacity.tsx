import { useLingui } from "@lingui/react/macro";
import {
	useIsFetching,
	useQueries,
	useQueryClient,
} from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type {
	ComponentBody,
	ComponentPage,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetFrameworkComponentTypeQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useEffect } from "react";
import { ReadFailed } from "@/features/networks/read-failed";
import {
	calmColour,
	type FieldDefaults,
	fieldValue,
	typeDefaults,
} from "@/features/networks/utils";
import { tabLinks } from "@/features/shell/tab-links";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { ArrowRight } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const SHOWN = 5;
const SOURCES = ["generators", "storage_units"] as const;
const NO_COLOUR = "#8b8b95";
const MORE_COLOUR = "var(--color-border-strong)";

type Part = {
	key: string;
	label: string;
	colour: string;
	mw: number;
	more?: boolean;
};

const NOT_A_COLOUR = new Set([
	"transparent",
	"currentcolor",
	"inherit",
	"initial",
	"unset",
	"revert",
	"revert-layer",
]);

function colourOf(value: unknown) {
	const shown = text(value)?.trim();
	return shown !== undefined &&
		!NOT_A_COLOUR.has(shown.toLowerCase()) &&
		CSS.supports("color", shown)
		? calmColour(shown)
		: calmColour(NO_COLOUR);
}

function text(value: unknown) {
	return typeof value === "string" && value !== "" ? value : null;
}

function sumByCarrier(
	sources: { page: ComponentPage; defaults: FieldDefaults }[],
	carriers: ComponentBody[],
): Part[] {
	const totals = new Map<string, number>();
	for (const { page, defaults } of sources)
		for (const component of page.items) {
			const raw = fieldValue(component, defaults, "p_nom");
			const mw =
				typeof raw === "number" || typeof raw === "string"
					? Number(raw)
					: Number.NaN;
			if (!Number.isFinite(mw) || mw <= 0) continue;
			const carrier = text(fieldValue(component, defaults, "carrier")) ?? "";
			totals.set(carrier, (totals.get(carrier) ?? 0) + mw);
		}
	const byName = new Map(carriers.map((each) => [each.name, each]));
	return [...totals]
		.map(([carrier, mw]) => {
			const known = byName.get(carrier);
			return {
				key: `carrier:${carrier}`,
				label: text(known?.nice_name) ?? (carrier || "—"),
				colour: colourOf(known?.color),
				mw,
			};
		})
		.sort((left, right) => right.mw - left.mw);
}

export function InstalledCapacity({
	network,
	version,
}: {
	network: Network;
	version?: string;
}) {
	const { t, i18n } = useLingui();
	const { project, name, framework } = network;
	const counts = network.component_counts ?? {};
	const shown =
		framework.toLowerCase() === "pypsa" &&
		(counts.generators ?? 0) + (counts.storage_units ?? 0) > 0;
	const pinned = version ?? network.version_id;
	const params = pinned == null ? undefined : { version: pinned };
	const reads = useQueries({
		queries: [...SOURCES, "carriers"].map((type) => ({
			...getListComponentsQueryOptions(project, name, type, params),
			enabled: shown,
		})),
	});
	const descriptions = useQueries({
		queries: SOURCES.map((type) => ({
			...getGetFrameworkComponentTypeQueryOptions(framework, type),
			enabled: shown,
		})),
	});
	const retired =
		version === undefined &&
		reads.some(
			(read) =>
				isApiNotFound(read.error) &&
				problemOf(read.error)?.type === "/problems/version-not-found",
		);
	const queryClient = useQueryClient();
	const refreshing =
		useIsFetching({
			queryKey: getGetNetworkQueryKey(project, name),
			exact: true,
		}) > 0;
	useEffect(() => {
		if (retired)
			void queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey(project, name),
				exact: true,
			});
	}, [retired, queryClient, project, name]);
	const gone = reads.find(
		(read) =>
			isApiNotFound(read.error) &&
			problemOf(read.error)?.type === "/problems/network-not-found",
	);
	if (gone) throw notFound();
	if (!shown) return null;

	const all = [...reads, ...descriptions];
	const failed =
		retired && refreshing ? [] : all.filter((query) => query.isError);
	const [generators, storageUnits, carriers] = reads.map((read) => read.data);
	const [generatorType, storageType] = descriptions.map(
		(description) => description.data,
	);
	const loaded =
		generators !== undefined &&
		storageUnits !== undefined &&
		carriers !== undefined &&
		generatorType !== undefined &&
		storageType !== undefined;
	const parts =
		loaded && failed.length === 0
			? sumByCarrier(
					[
						{ page: generators, defaults: typeDefaults(generatorType) },
						{ page: storageUnits, defaults: typeDefaults(storageType) },
					],
					carriers.items,
				)
			: [];
	const total = parts.reduce((sum, part) => sum + part.mw, 0);
	if (failed.length === 0 && loaded && total === 0) return null;

	const power = (mw: number) =>
		mw >= 1000
			? t`${i18n.number(mw / 1000, { maximumFractionDigits: 1 })} GW`
			: t`${i18n.number(Math.round(mw))} MW`;
	const tip = (part: Part) => {
		const amount = power(part.mw);
		const label = part.label;
		return t`${label} · ${amount}`;
	};
	const rest = parts.slice(SHOWN);
	const restMw = rest.reduce((sum, part) => sum + part.mw, 0);
	const drawn: Part[] =
		restMw > 0
			? [
					...parts.slice(0, SHOWN),
					{
						key: "more",
						label: t`${i18n.number(rest.length)} more`,
						colour: MORE_COLOUR,
						mw: restMw,
						more: true,
					},
				]
			: parts;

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
								flexGrow: (part.mw / total) * 100,
								backgroundColor: part.colour,
							}}
						/>
					))}
				</div>
				<ul
					aria-label={t`Installed capacity by carrier`}
					className="mt-2 flex flex-col"
				>
					{drawn.map((part) => (
						<li
							key={part.key}
							className="flex items-center gap-2 rounded-lg px-2 py-1.25 text-sm"
						>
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
							<span className="ms-auto text-foreground tabular-nums">
								{power(part.mw)}
							</span>
							<span className="w-9 text-end text-muted-foreground tabular-nums">
								{i18n.number(part.mw / total, {
									style: "percent",
									maximumFractionDigits: 0,
								})}
							</span>
						</li>
					))}
				</ul>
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
					{total > 0 && (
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
