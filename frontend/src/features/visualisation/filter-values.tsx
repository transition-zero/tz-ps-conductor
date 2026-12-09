import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { Fragment, useEffect, useEffectEvent, useId, useState } from "react";
import { FILTER_PAUSE } from "@/features/visualisation/constants";
import {
	type ChartFilterCondition,
	type FilterField,
	nounFor,
	valueFilter,
} from "@/features/visualisation/filters";
import { usePageFilter } from "@/features/visualisation/use-page-filter";
import {
	answeredNumber,
	type ChartSettings,
} from "@/features/visualisation/utils";
import { countQueryOptions } from "@/features/visualisation/values-query";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { SearchIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Label } from "@/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

const CHIPS = 4;

export interface FilterValuesProps {
	network: Network;
	settings: ChartSettings;
	condition: ChartFilterCondition;
	field: FilterField;
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	// The type's plural name in lower case, as "generators".
	typeNoun: string;
	disabled: boolean;
	/** A page filter's row, counted under the page's other conditions. */
	page?: boolean;
	onChange: (values: (string | null)[]) => void;
}

export function FilterValues({
	network,
	settings,
	condition,
	field,
	carriers,
	typeNoun,
	disabled,
	page = false,
	onChange,
}: FilterValuesProps) {
	const { t, i18n } = useLingui();
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");
	// Ticks wait here until they pause or the picker closes: each save sends the chart's
	// request and the count.
	const [ticked, setTicked] = useState<(string | null)[] | null>(null);
	const values = ticked ?? condition.values;
	const save = () => {
		if (ticked === null) return;
		onChange(ticked);
		setTicked(null);
	};
	const saveLater = useEffectEvent(save);
	useEffect(() => {
		if (ticked === null) return;
		const timer = setTimeout(saveLater, FILTER_PAUSE);
		return () => clearTimeout(timer);
	}, [ticked]);
	const carrierOf = (value: string | null) =>
		field.key === "carrier" && value !== null ? carriers.get(value) : undefined;
	const labelOf = (value: string | null) =>
		value === null
			? t`No value`
			: value === ""
				? t`Empty text`
				: (carrierOf(value)?.label ?? value);
	const plural = field.plural ?? nounFor(i18n, field.noun, 2);
	const every = {
		component_type: settings.componentType,
		match: "all" as const,
		conditions: [],
	};
	// In "or" mode another row widens the chart, so a value counts every component with it.
	const any = settings.filter.match === "any";
	const others = any
		? every
		: (valueFilter(
				{
					...settings,
					filter: {
						...settings.filter,
						conditions: settings.filter.conditions.filter(
							({ id }) => id !== condition.id,
						),
					},
				},
				network.framework,
			) ?? every);
	const { project, name } = network;
	const { conditions } = usePageFilter();
	const paged = page
		? conditions.filter(({ key }) => key !== condition.key)
		: conditions;
	const listed = useQuery({
		...countQueryOptions(project, name, network, every, [field.key]),
		enabled: open,
	});
	const counted = useQuery({
		...countQueryOptions(project, name, network, others, [field.key], paged),
		enabled: open,
		placeholderData: keepPreviousData,
	});
	// Undefined until the counts arrive; then a group the answer lacks counts 0.
	const counts =
		counted.data &&
		new Map(
			(counted.data.keys[0]?.values ?? []).map((value, at) => [
				value,
				answeredNumber(counted.data?.series[0]?.values[at] ?? null) ?? 0,
			]),
		);
	// The value list is only known once it arrives: no total or Select all before.
	const ready = listed.isSuccess;
	const held = listed.data?.keys[0]?.values ?? [];
	const heldSet = new Set(held);
	const options = (
		ready ? [...held, ...values.filter((value) => !heldSet.has(value))] : []
	)
		.map((value) => ({
			value,
			label: labelOf(value),
			count: counts && (counts.get(value) ?? 0),
		}))
		.sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
	const needle = search.trim().toLocaleLowerCase();
	const matches = needle
		? options.filter(
				({ value, label }) =>
					label.toLocaleLowerCase().includes(needle) ||
					(value ?? "").toLocaleLowerCase().includes(needle),
			)
		: options;
	const chosen = new Set(values);
	const toggle = (value: string | null, on: boolean) =>
		setTicked(
			on ? [...values, value] : values.filter((each) => each !== value),
		);
	const total = i18n.number(options.length);
	const selected = i18n.number(values.length);
	const matched = i18n.number(matches.length);
	const empty = values.length === 0;
	const id = useId();
	const keyOf = (value: string | null) =>
		value === null ? "null" : `value:${value}`;
	const fieldLabel = field.label;
	const toggleOpen = (next: boolean) => {
		setOpen(next);
		if (next) return;
		setSearch("");
		save();
	};
	return (
		<Popover open={open} onOpenChange={toggleOpen}>
			<PopoverTrigger
				disabled={disabled}
				aria-label={t`${fieldLabel} values`}
				aria-describedby={`${id}-held`}
				render={
					<button
						type="button"
						className="flex min-h-8 w-full min-w-0 flex-wrap items-center gap-1 rounded-md border border-input bg-card px-1.5 py-1 text-start text-sm outline-none hover:border-foreground-faint focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-60 data-popup-open:border-ring data-popup-open:ring-2 data-popup-open:ring-ring/25"
					/>
				}
			>
				{empty ? (
					<span id={`${id}-held`} className="px-1 text-muted-foreground">
						{t`Choose ${plural}…`}
					</span>
				) : (
					<span id={`${id}-held`} className="contents">
						{values.slice(0, CHIPS).map((value) => (
							<Fragment key={keyOf(value)}>
								{" "}
								<span className="flex items-center gap-1.5 rounded-sm bg-foreground/7 px-1.5 py-0.5">
									{carrierOf(value)?.colour && (
										<span
											aria-hidden
											className="size-2 rounded-xs"
											style={{ background: carrierOf(value)?.colour }}
										/>
									)}
									{labelOf(value)}
								</span>
							</Fragment>
						))}{" "}
						{values.length > CHIPS && (
							<span className="px-1 text-muted-foreground">
								{t`+${i18n.number(values.length - CHIPS)} more`}
							</span>
						)}
					</span>
				)}
			</PopoverTrigger>
			<PopoverContent
				align="start"
				aria-label={t`Choose ${plural}`}
				className="w-(--anchor-width) gap-0 p-0"
			>
				<div className="p-2">
					<InputGroup>
						<InputGroupAddon>
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							type="search"
							aria-label={t`Search ${plural}`}
							placeholder={
								ready ? t`Search ${total} ${plural}` : t`Search ${plural}`
							}
							value={search}
							onChange={(event) => setSearch(event.target.value)}
						/>
					</InputGroup>
				</div>
				<div className="flex items-center gap-1 border-b px-3 pb-1.5 text-muted-foreground text-xs">
					<span className="me-auto">{t`Most ${typeNoun} first`}</span>
					<Button
						variant="ghost"
						size="xs"
						disabled={!ready || matches.length === 0}
						onClick={() =>
							setTicked([
								...values,
								...matches
									.map(({ value }) => value)
									.filter((value) => !chosen.has(value)),
							])
						}
					>
						{needle ? t`Select all ${matched}` : t`Select all`}
					</Button>
					<Button
						variant="ghost"
						size="xs"
						disabled={empty}
						onClick={() => setTicked([])}
					>
						{t`Clear`}
					</Button>
				</div>
				<ScrollArea className="flex max-h-80 min-h-0 flex-col">
					<div className="flex flex-col py-1">
						{matches.map(({ value, label, count }, at) => (
							<Label
								key={keyOf(value)}
								className="cursor-pointer gap-2.5 px-3 py-1.5 font-normal hover:bg-accent"
							>
								<Checkbox
									aria-label={label}
									aria-describedby={`${id}-count-${at}`}
									checked={chosen.has(value)}
									onCheckedChange={(on) => toggle(value, on)}
								/>
								{carrierOf(value)?.colour && (
									<span
										aria-hidden
										className="size-2 shrink-0 rounded-xs"
										style={{ background: carrierOf(value)?.colour }}
									/>
								)}
								<span className="min-w-0 flex-1 truncate">{label}</span>
								<span
									id={`${id}-count-${at}`}
									className="text-muted-foreground tabular-nums"
								>
									{count === undefined
										? counted.isError
											? "—"
											: t`Counting…`
										: i18n.number(count)}
								</span>
							</Label>
						))}
						{listed.isPending && (
							<p className="px-3 py-2 text-muted-foreground">
								{t`Reading the values…`}
							</p>
						)}
						{listed.isError && (
							<p className="px-3 py-2 text-muted-foreground">
								{t`The values could not be read.`}
							</p>
						)}
						{ready && !held.some((value) => value !== null) && (
							<p className="px-3 py-2 text-muted-foreground">
								{t`No values on this network.`}
							</p>
						)}
						{counted.isError && (
							<p className="px-3 py-2 text-muted-foreground text-xs">
								{t`The counts could not be read.`}
							</p>
						)}
					</div>
				</ScrollArea>
				<div className="flex items-center gap-2 border-t p-2 ps-3 text-muted-foreground text-xs">
					<span className="me-auto">
						{!ready
							? t`${selected} selected`
							: any
								? t`${selected} of ${total} selected`
								: t`${selected} of ${total} selected · counts allow for the other filters`}
					</span>
					<Button size="sm" onClick={() => toggleOpen(false)}>
						{t`Done`}
					</Button>
				</div>
			</PopoverContent>
		</Popover>
	);
}
