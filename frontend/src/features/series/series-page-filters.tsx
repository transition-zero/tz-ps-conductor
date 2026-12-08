import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import {
	FilterBar,
	FilterBarChip,
	type FilterBarChipControls,
	type FilterBarFilter,
	FilterBarValues,
} from "@/components/filter-bar";
import type {
	FilterField,
	SeriesSetSearch,
} from "@/features/series/series-set";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { RadioGroup, RadioGroupItem } from "@/ui/radio-group";

// Typing waits this long before the URL, and so the page's read, follows it.
const TYPING_MS = 250;
// The chip keys of the filters that are not a field: a field's name holds no space.
const SERIES = " series";
const NAME = " name";
const COMPONENT = " component";

export interface SeriesPageFiltersProps {
	noun: string;
	filters: readonly FilterField[];
	search: SeriesSetSearch;
	// An output's page leaves the series filter out: every component holds one.
	seriesFilter: boolean;
	onChange: (change: Partial<SeriesSetSearch>, replace?: boolean) => void;
}

export function SeriesPageFilters({
	noun,
	filters,
	search,
	seriesFilter,
	onChange,
}: SeriesPageFiltersProps) {
	const { t } = useLingui();
	const chosen = search.filter ?? {};
	// A picker stays open until dismissed even after unticking its last value can drop the
	// field from `filters`.
	const known = useRef(new Map<string, FilterField>());
	for (const filter of filters) known.current.set(filter.field.name, filter);
	const series = seriesFilter ? search.series : undefined;
	const setKeys = (key: string, next: string[]) => {
		const { [key]: _left, ...others } = chosen;
		onChange({
			filter: next.length === 0 ? others : { ...others, [key]: next },
		});
	};
	const keyFilter = (filter: FilterField): FilterBarFilter => {
		const key = filter.field.name;
		const values = chosen[key] ?? [];
		return {
			key,
			label: key,
			held: values.length > 0,
			remove: () => setKeys(key, []),
			chip: (controls) => (
				<SeriesPageFiltersKeys
					filter={filter}
					values={values}
					onChange={(next) => setKeys(key, next)}
					{...controls}
				/>
			),
		};
	};
	return (
		<FilterBar
			label={t`Filter ${noun}`}
			onClear={() =>
				onChange({
					name: undefined,
					component: undefined,
					series: undefined,
					filter: undefined,
				})
			}
			filters={(open) => {
				const gone = open === undefined ? undefined : known.current.get(open);
				return [
					{
						key: NAME,
						label: t`Name contains`,
						held: search.name !== undefined,
						remove: () => onChange({ name: undefined }),
						chip: (controls) => (
							<SeriesPageFiltersName
								label={t`Name contains`}
								named={(text) => t`Name contains ${text}`}
								value={search.name}
								onChange={(next) => onChange({ name: next }, true)}
								{...controls}
							/>
						),
					},
					{
						key: COMPONENT,
						label: t`Name is`,
						held: search.component !== undefined,
						remove: () => onChange({ component: undefined }),
						chip: (controls) => (
							<SeriesPageFiltersName
								label={t`Name is`}
								named={(text) => t`Name is ${text}`}
								value={search.component}
								onChange={(next) => onChange({ component: next }, true)}
								{...controls}
							/>
						),
					},
					...(seriesFilter
						? [
								{
									key: SERIES,
									label: t`Series`,
									held: series !== undefined,
									remove: () => onChange({ series: undefined }),
									chip: (controls: FilterBarChipControls) => (
										<SeriesPageFiltersSeries
											value={series}
											onChange={(next) => onChange({ series: next })}
											{...controls}
										/>
									),
								},
							]
						: []),
					...filters.map(keyFilter),
					...(gone !== undefined &&
					!filters.some(({ field }) => field.name === gone.field.name)
						? [keyFilter(gone)]
						: []),
				];
			}}
		/>
	);
}

function SeriesPageFiltersName({
	label,
	named,
	value,
	open,
	away,
	onOpenChange,
	onChange,
	onRemove,
}: {
	label: string;
	named: (text: string) => string;
	value: string | undefined;
	open: boolean;
	away: () => HTMLElement | null;
	onOpenChange: (open: boolean) => void;
	onChange: (value: string | undefined) => void;
	onRemove: () => void;
}) {
	const held = value ?? "";
	const [typed, setTyped] = useState(held);
	const sent = useRef(held);
	const latest = useRef(onChange);
	latest.current = onChange;
	// The URL echoing what this input sent must not overwrite what was typed since.
	useEffect(() => {
		if (held !== sent.current) {
			sent.current = held;
			setTyped(held);
		}
	}, [held]);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => {
		if (typed === held) return;
		timer.current = setTimeout(() => {
			sent.current = typed;
			latest.current(typed || undefined);
		}, TYPING_MS);
		return () => clearTimeout(timer.current);
	}, [typed, held]);
	// The chip lives on the URL's value, so a new one stays open until the URL has it.
	const [closing, setClosing] = useState(false);
	useEffect(() => {
		if (closing && held === typed) {
			setClosing(false);
			onOpenChange(false);
		}
	}, [closing, held, typed, onOpenChange]);
	// Closing sends the text at once, as a chip left empty goes with it.
	const close = () => {
		clearTimeout(timer.current);
		if (typed === held) return onOpenChange(false);
		sent.current = typed;
		onChange(typed || undefined);
		if (typed === "") onOpenChange(false);
		else setClosing(true);
	};
	return (
		<FilterBarChip
			label={typed === "" ? label : named(typed)}
			field={label}
			open={open}
			goes={typed === ""}
			away={away}
			onOpenChange={(next) => (next ? onOpenChange(true) : close())}
			onRemove={onRemove}
		>
			<div className="p-2">
				<Input
					type="text"
					aria-label={label}
					autoFocus
					value={typed}
					onChange={(event) => setTyped(event.target.value)}
					onKeyDown={(event) => {
						if (
							event.key === "Enter" &&
							!event.nativeEvent.isComposing &&
							event.keyCode !== 229
						)
							close();
					}}
				/>
			</div>
		</FilterBarChip>
	);
}

function SeriesPageFiltersSeries({
	value,
	open,
	away,
	onOpenChange,
	onChange,
	onRemove,
}: {
	value: "with" | "without" | undefined;
	open: boolean;
	away: () => HTMLElement | null;
	onOpenChange: (open: boolean) => void;
	onChange: (value: "with" | "without") => void;
	onRemove: () => void;
}) {
	const { t } = useLingui();
	const field = t`Series`;
	return (
		<FilterBarChip
			label={
				value === "with"
					? t`with a series`
					: value === "without"
						? t`without a series`
						: field
			}
			field={field}
			open={open}
			goes={value === undefined}
			away={away}
			onOpenChange={onOpenChange}
			onRemove={onRemove}
		>
			<RadioGroup
				aria-label={field}
				value={value ?? null}
				onValueChange={(next) => {
					if (next === "with" || next === "without") onChange(next);
				}}
				className="gap-0 py-1"
			>
				<Label className="cursor-pointer gap-2.5 px-3 py-1.5 font-normal hover:bg-accent">
					<RadioGroupItem value="with" />
					{t`With a series`}
				</Label>
				<Label className="cursor-pointer gap-2.5 px-3 py-1.5 font-normal hover:bg-accent">
					<RadioGroupItem value="without" />
					{t`Without a series`}
				</Label>
			</RadioGroup>
		</FilterBarChip>
	);
}

function SeriesPageFiltersKeys({
	filter: { field, keys },
	...rest
}: FilterBarChipControls & {
	filter: FilterField;
	values: readonly string[];
	onChange: (values: string[]) => void;
}) {
	const { t } = useLingui();
	const keyLabel = (key: string) =>
		key === ""
			? t`Not set`
			: field.value_type === "bool" && key === "true"
				? t`Yes`
				: field.value_type === "bool" && key === "false"
					? t`No`
					: key;
	return (
		<FilterBarValues
			field={field.name}
			options={keys}
			valueLabel={keyLabel}
			{...rest}
		/>
	);
}
