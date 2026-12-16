import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	ComponentTypeDescription,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
	ChartStoreContext,
	ChartTimeWindow,
	type ChartWindow,
	createChartStore,
	sameWindow,
} from "@/components/chart";
import { trackSettled } from "@/features/product-tips/track-settled";
import { ChartFilters } from "@/features/visualisation/chart-filters";
import { NO_FILTER } from "@/features/visualisation/constants";
import {
	PAGE_KEYS,
	type PageSearch,
	windowAt,
	windowLabels,
} from "@/features/visualisation/dashboards";
import {
	type ChartFilterCondition,
	filterFields,
} from "@/features/visualisation/filters";
import type { ChartSettings } from "@/features/visualisation/utils";
import { Button } from "@/ui/button";
import { FunnelIcon, XIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

// The type the page's value lists are read from: the first held type with both keys.
const PREFERRED = "Generator";

export interface PageFilterProps {
	network: Network;
	page: PageSearch;
	/** False on a network whose framework takes no filter: the time window alone shows. */
	filterable: boolean;
	/** The held types' descriptions and those their references name. */
	descriptions: readonly ComponentTypeDescription[];
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	onChange: (page: PageSearch) => void;
}

/** The descriptions the page's rows read: one type's carrier and bus, and its bus's carrier. */
function pageDescriptions(descriptions: readonly ComponentTypeDescription[]) {
	const holds = ({ fields }: ComponentTypeDescription, name: string) =>
		fields.some((field) => field.name === name);
	const base = [...descriptions]
		.sort(
			(a, b) =>
				Number(b.component_type === PREFERRED) -
				Number(a.component_type === PREFERRED),
		)
		.find((each) => holds(each, "carrier") && holds(each, "bus"));
	if (!base) return undefined;
	const keys = new Set(PAGE_KEYS);
	const bus = descriptions.find(
		({ component_type }) => component_type === "Bus",
	);
	return {
		type: base.component_type,
		descriptions: [
			{
				...base,
				fields: base.fields.filter(({ name }) => keys.has(name)),
			},
			...(bus && base.component_type !== "Bus"
				? [
						{
							...bus,
							fields: bus.fields.filter(({ name }) => keys.has(`bus.${name}`)),
						},
					]
				: []),
		],
	};
}

/** The page's own controls: a chip per condition, Filter all cards, and the time window. */
export function PageFilter({
	network,
	page,
	filterable,
	descriptions,
	carriers,
	onChange,
}: PageFilterProps) {
	const { t } = useLingui();
	const conditions = page.filter ?? [];
	const labels = network.timesteps ?? [];
	const read = filterable ? pageDescriptions(descriptions) : undefined;
	// Rows being written, some with no value yet, while the popover is open.
	const [rows, setRows] = useState<readonly ChartFilterCondition[] | null>(
		null,
	);
	const shown =
		rows ??
		conditions.map((condition) => ({ ...condition, id: condition.key }));
	const fields = read
		? filterFields(read.type, read.descriptions).flatMap(
				(group) => group.fields,
			)
		: [];
	const labelOf = (key: string) =>
		fields.find((field) => field.key === key)?.label ?? key;
	const spelt = (key: string, value: string | null) =>
		value === null
			? t`No value`
			: key === "carrier"
				? (carriers.get(value)?.label ?? value)
				: value;
	const write = (next: readonly ChartFilterCondition[]) => {
		setRows(next);
		const applied = next.flatMap(({ key, operator, values }) =>
			values.length > 0 ? [{ key, operator, values: [...values] }] : [],
		);
		onChange({ ...page, filter: applied });
	};
	const settings: ChartSettings | undefined = read && {
		id: "page",
		cols: 12,
		rows: 1,
		preset: null,
		result: false,
		componentType: read.type,
		value: null,
		x: "",
		colour: null,
		facet: null,
		aggregate: "sum",
		resolution: "as-modelled",
		type: "column",
		xLimit: "largest",
		filter: { ...NO_FILTER, conditions: shown },
	};
	const count = conditions.length;
	return (
		<>
			{read && count > 0 && (
				<div className="flex flex-wrap gap-2 max-sm:order-last max-sm:w-full">
					{conditions.map(({ key, operator, values }) => {
						const label = labelOf(key);
						const named = values.map((value) => spelt(key, value)).join(", ");
						return (
							<span
								key={key}
								className="flex h-8 items-center gap-1.5 rounded-md border border-brand/40 bg-brand/9 ps-2.5 pe-0.5 text-sm"
							>
								<span className="text-muted-foreground">
									{operator === "not in" ? t`${label} not` : label}
								</span>
								<span className="font-medium">{named}</span>
								<Button
									variant="ghost"
									size="icon-xs"
									aria-label={t`Remove the ${label} filter`}
									onClick={() =>
										onChange({
											...page,
											filter: conditions.filter((each) => each.key !== key),
										})
									}
								>
									<XIcon />
								</Button>
							</span>
						);
					})}
				</div>
			)}
			{read && settings && (
				<Popover onOpenChange={(open) => setRows(open ? shown : null)}>
					<PopoverTrigger
						render={
							<Button
								variant="outline"
								aria-label={
									count > 0
										? plural(count, {
												one: "Filter all cards, # condition",
												other: "Filter all cards, # conditions",
											})
										: t`Filter all cards`
								}
								className="bg-card max-sm:px-2"
							/>
						}
					>
						<FunnelIcon />
						<span className="max-sm:sr-only">{t`Filter all cards`}</span>
					</PopoverTrigger>
					<PopoverContent
						variant="panel"
						align="end"
						aria-label={t`Filter all cards`}
						className="w-120 gap-0 p-0"
					>
						<ChartFilters
							network={network}
							settings={settings}
							descriptions={read.descriptions}
							carriers={carriers}
							typeNoun=""
							readOnly={false}
							page
							onChange={(filter) => write(filter.conditions)}
						/>
					</PopoverContent>
				</Popover>
			)}
			<PageFilterWindow
				labels={labels}
				window={windowAt(labels, page.window)}
				onChange={(window) => {
					trackSettled("time_window_changed", {
						scope: "page",
						cleared: window === null ? "yes" : "no",
					});
					const { window: _, ...rest } = page;
					onChange(
						window ? { ...rest, window: windowLabels(labels, window) } : rest,
					);
				}}
			/>
		</>
	);
}

function PageFilterWindow({
	labels,
	window,
	onChange,
}: {
	labels: readonly string[];
	window: ChartWindow | null;
	onChange: (window: ChartWindow | null) => void;
}) {
	const [store] = useState(() => createChartStore(window));
	const latest = useRef(window);
	const changed = useEffectEvent(onChange);
	useEffect(
		() =>
			store.subscribe(({ window: picked }) => {
				if (!sameWindow(picked, latest.current)) changed(picked);
			}),
		[store],
	);
	// The address leads: a reload, Back or a copied link sets the picker.
	useEffect(() => {
		latest.current = window;
		if (!sameWindow(store.getState().window, window))
			store.setState({ window });
	}, [store, window]);
	return (
		<ChartStoreContext value={store}>
			<ChartTimeWindow labels={labels} page />
		</ChartStoreContext>
	);
}
