import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type {
	FilterField,
	SeriesSetSearch,
} from "@/features/series/series-set";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { PlusIcon, SearchIcon, XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Label } from "@/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/ui/radio-group";
import { ScrollArea } from "@/ui/scroll-area";

// Typing waits this long before the URL, and so the page's read, follows it.
const TYPING_MS = 250;
// The series filter's chip key: a field's name holds no space.
const SERIES = " series";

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
	// A one-component page shows its component here, so its filter is seen and cleared.
	const name = search.name ?? search.component ?? "";
	const [typed, setTyped] = useState(name);
	const sent = useRef(name);
	const latest = useRef(onChange);
	latest.current = onChange;
	// The URL echoing what this input sent must not overwrite what was typed since.
	useEffect(() => {
		if (name !== sent.current) {
			sent.current = name;
			setTyped(name);
		}
	}, [name]);
	useEffect(() => {
		if (typed === name) return;
		const timer = setTimeout(() => {
			sent.current = typed;
			latest.current({ name: typed || undefined, component: undefined }, true);
		}, TYPING_MS);
		return () => clearTimeout(timer);
	}, [typed, name]);
	// The chip whose picker is open, which stays while it has no value.
	const [open, setOpen] = useState<string>();
	const add = useRef<HTMLButtonElement>(null);
	const nameBox = useRef<HTMLInputElement>(null);
	const away = () => add.current ?? nameBox.current;
	const chosen = search.filter ?? {};
	const series = seriesFilter ? search.series : undefined;
	const held = (key: string) => (chosen[key]?.length ?? 0) > 0;
	const keyChips = [
		...Object.keys(chosen).flatMap((key) => {
			const filter = filters.find(({ field }) => field.name === key);
			return filter !== undefined && (held(key) || open === key)
				? [filter]
				: [];
		}),
		...filters.filter(
			({ field }) => field.name === open && !Object.hasOwn(chosen, open),
		),
	];
	const seriesChip = seriesFilter && (series !== undefined || open === SERIES);
	const addable = [
		...(seriesFilter && !seriesChip ? [{ key: SERIES, label: t`Series` }] : []),
		...filters
			.filter((filter) => !keyChips.includes(filter))
			.map(({ field }) => ({ key: field.name, label: field.name })),
	];
	const anySet = name !== "" || series !== undefined || keyChips.length > 0;
	const setKeys = (key: string, next: string[]) => {
		const { [key]: _left, ...others } = chosen;
		onChange({
			filter: next.length === 0 ? others : { ...others, [key]: next },
		});
	};
	const openChip = (key: string) => (next: boolean) =>
		setOpen((current) => (next ? key : current === key ? undefined : current));

	return (
		<search
			aria-label={t`Filter ${noun}`}
			className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1 focus-within:border-ring"
		>
			<SearchIcon
				aria-hidden="true"
				className="size-4 shrink-0 text-foreground-secondary"
			/>
			<Input
				ref={nameBox}
				type="search"
				aria-label={t`Name`}
				placeholder={t`Part of a name`}
				className="h-7 w-40 border-0 bg-transparent px-1 text-sm focus-visible:ring-0"
				value={typed}
				onChange={(event) => setTyped(event.target.value)}
			/>
			<span aria-hidden="true" className="h-5 w-px bg-border" />
			{seriesChip && (
				<SeriesPageFiltersSeries
					value={series}
					open={open === SERIES}
					away={away}
					onOpenChange={openChip(SERIES)}
					onChange={(next) => onChange({ series: next })}
					onRemove={() => {
						setOpen(undefined);
						onChange({ series: undefined });
						away()?.focus();
					}}
				/>
			)}
			{keyChips.map((filter) => {
				const key = filter.field.name;
				return (
					<SeriesPageFiltersKeys
						key={key}
						filter={filter}
						values={chosen[key] ?? []}
						open={open === key}
						away={away}
						onOpenChange={openChip(key)}
						onChange={(next) => setKeys(key, next)}
						onRemove={() => {
							setOpen(undefined);
							setKeys(key, []);
							away()?.focus();
						}}
					/>
				);
			})}
			{addable.length > 0 && (
				<DropdownMenu>
					<DropdownMenuTrigger
						ref={add}
						render={
							<Button
								variant="ghost"
								size="sm"
								className="text-foreground-secondary"
							/>
						}
					>
						<PlusIcon />
						{t`Add filter`}
					</DropdownMenuTrigger>
					{/* Focus goes to the chip's picker that the pick opens, not back here. */}
					<DropdownMenuContent finalFocus={false}>
						{addable.map(({ key, label }) => (
							<DropdownMenuItem key={key} onClick={() => setOpen(key)}>
								{label}
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			{anySet && (
				<Button
					variant="ghost"
					size="sm"
					className="ms-auto text-foreground-secondary"
					onClick={() => {
						setTyped("");
						sent.current = "";
						setOpen(undefined);
						// Clear goes with what it clears, so focus would fall to the page.
						nameBox.current?.focus();
						onChange({
							name: undefined,
							component: undefined,
							series: undefined,
							filter: undefined,
						});
					}}
				>
					{t`Clear`}
				</Button>
			)}
		</search>
	);
}

function SeriesPageFiltersChip({
	label,
	field,
	open,
	goes,
	away,
	onOpenChange,
	onRemove,
	children,
}: {
	label: string;
	field: string;
	open: boolean;
	// The chip has no value, so closing its picker takes it away.
	goes: boolean;
	// Where focus goes once a picker closes on a chip that goes with it.
	away: () => HTMLElement | null;
	onOpenChange: (open: boolean) => void;
	onRemove: () => void;
	children: ReactNode;
}) {
	const { t } = useLingui();
	return (
		<span className="flex h-7 min-w-0 max-w-80 items-center rounded-md border border-border bg-muted/60 text-sm">
			<Popover open={open} onOpenChange={onOpenChange}>
				<PopoverTrigger
					render={
						<button
							type="button"
							className="min-w-0 truncate rounded-s-md ps-2 pe-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/25"
						/>
					}
				>
					{label}
				</PopoverTrigger>
				<PopoverContent
					align="start"
					finalFocus={goes ? away : true}
					className="gap-0 p-0"
				>
					{children}
				</PopoverContent>
			</Popover>
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label={t`Remove the ${field} filter`}
				onClick={onRemove}
			>
				<XIcon />
			</Button>
		</span>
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
		<SeriesPageFiltersChip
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
		</SeriesPageFiltersChip>
	);
}

function SeriesPageFiltersKeys({
	filter: { field, keys },
	values,
	open,
	away,
	onOpenChange,
	onChange,
	onRemove,
}: {
	filter: FilterField;
	values: readonly string[];
	open: boolean;
	away: () => HTMLElement | null;
	onOpenChange: (open: boolean) => void;
	onChange: (values: string[]) => void;
	onRemove: () => void;
}) {
	const { t } = useLingui();
	const [search, setSearch] = useState("");
	const keyLabel = (key: string) =>
		key === ""
			? t`Not set`
			: field.value_type === "bool" && key === "true"
				? t`Yes`
				: field.value_type === "bool" && key === "false"
					? t`No`
					: key;
	const fieldName = field.name;
	const shownValues = values.map(keyLabel).join(", ");
	const needle = search.trim().toLocaleLowerCase();
	const matches = needle
		? keys.filter((key) => keyLabel(key).toLocaleLowerCase().includes(needle))
		: keys;
	const chosen = new Set(values);
	return (
		<SeriesPageFiltersChip
			label={
				values.length === 0 ? fieldName : t`${fieldName} is ${shownValues}`
			}
			field={fieldName}
			open={open}
			goes={values.length === 0}
			away={away}
			onOpenChange={(next) => {
				onOpenChange(next);
				if (!next) setSearch("");
			}}
			onRemove={onRemove}
		>
			<div className="p-2">
				<InputGroup>
					<InputGroupAddon>
						<SearchIcon />
					</InputGroupAddon>
					<InputGroupInput
						type="search"
						aria-label={t`Search ${fieldName} values`}
						placeholder={t`Search values`}
						value={search}
						onChange={(event) => setSearch(event.target.value)}
					/>
				</InputGroup>
			</div>
			<ScrollArea className="flex max-h-80 min-h-0 flex-col border-t">
				<div className="flex flex-col py-1">
					{matches.map((key) => (
						<Label
							key={key}
							className="cursor-pointer gap-2.5 px-3 py-1.5 font-normal hover:bg-accent"
						>
							<Checkbox
								checked={chosen.has(key)}
								onCheckedChange={(on) =>
									onChange(
										on
											? keys.filter((each) => each === key || chosen.has(each))
											: values.filter((each) => each !== key),
									)
								}
							/>
							{keyLabel(key)}
						</Label>
					))}
					{matches.length === 0 && (
						<p className="px-3 py-1.5 text-muted-foreground">
							{t`No value matches.`}
						</p>
					)}
				</div>
			</ScrollArea>
		</SeriesPageFiltersChip>
	);
}
