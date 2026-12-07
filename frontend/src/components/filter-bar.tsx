import { useLingui } from "@lingui/react/macro";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { PlusIcon, SearchIcon, XIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Label } from "@/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

/** What the bar hands a chip: its picker's state, and the way out of it. */
export interface FilterBarChipControls {
	open: boolean;
	// Where focus goes once a picker closes on a chip that goes with it.
	away: () => HTMLElement | null;
	onOpenChange: (open: boolean) => void;
	onRemove: () => void;
}

export interface FilterBarFilter {
	key: string;
	// Its entry in Add filter.
	label: string;
	// It has a value, so its chip shows with its picker closed.
	held: boolean;
	chip: (controls: FilterBarChipControls) => ReactNode;
	remove: () => void;
}

export interface FilterBarProps {
	label: string;
	// Given the key of the chip whose picker is open, which stays while it has no value:
	// a filter that went with its last value must stay in the list while it is open.
	filters: (open: string | undefined) => readonly FilterBarFilter[];
	onClear: () => void;
}

/** A filter is a chip; Add filter offers the rest, and Clear takes every chip away. */
export function FilterBar({ label, filters, onClear }: FilterBarProps) {
	const { t } = useLingui();
	const [open, setOpen] = useState<string>();
	const add = useRef<HTMLButtonElement>(null);
	const picked = useRef(false);
	const refocus = useRef(false);
	// Add filter is not drawn while every filter is in use, so focus waits for it.
	const focusAdd = () => {
		if (add.current) add.current.focus();
		else refocus.current = true;
	};
	const away = () => {
		if (!add.current) refocus.current = true;
		return add.current;
	};
	useEffect(() => {
		if (refocus.current && add.current) {
			refocus.current = false;
			add.current.focus();
		}
	});
	const all = filters(open);
	const chips = all.filter(({ key, held }) => held || open === key);
	const addable = all.filter((filter) => !chips.includes(filter));
	const anySet = all.some(({ held }) => held);
	const openChip = (key: string) => (next: boolean) =>
		setOpen((current) => (next ? key : current === key ? undefined : current));

	return (
		<search
			aria-label={label}
			className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1 focus-within:border-ring"
		>
			{chips.map(({ key, chip, remove }) => (
				<Fragment key={key}>
					{chip({
						open: open === key,
						away,
						onOpenChange: openChip(key),
						onRemove: () => {
							setOpen(undefined);
							remove();
							focusAdd();
						},
					})}
				</Fragment>
			))}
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
					{/* A pick hands focus to the chip's picker it opens; Escape comes back here. */}
					<DropdownMenuContent
						className="w-max"
						finalFocus={() => {
							const handed = picked.current;
							picked.current = false;
							return !handed;
						}}
					>
						{addable.map(({ key, label: entry }) => (
							<DropdownMenuItem
								key={key}
								onClick={() => {
									picked.current = true;
									setOpen(key);
								}}
							>
								{entry}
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
						setOpen(undefined);
						// Clear goes with what it clears, so focus would fall to the page.
						focusAdd();
						onClear();
					}}
				>
					{t`Clear`}
				</Button>
			)}
		</search>
	);
}

export function FilterBarChip({
	label,
	field,
	open,
	goes,
	away,
	onOpenChange,
	onRemove,
	children,
}: Omit<FilterBarChipControls, "onRemove"> & {
	label: string;
	field: string;
	// The chip has no value, so closing its picker takes it away.
	goes: boolean;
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
					aria-label={field}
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

/** A chip that keeps the rows holding any of the values ticked in its searchable list. */
export function FilterBarValues({
	field,
	options,
	values,
	valueLabel,
	note,
	open,
	away,
	onOpenChange,
	onChange,
	onRemove,
}: FilterBarChipControls & {
	field: string;
	// The values offered, in order. Every ticked value is among them.
	options: readonly string[];
	values: readonly string[];
	valueLabel: (value: string) => string;
	// Said under the list, as while its values are read.
	note?: ReactNode;
	onChange: (values: string[]) => void;
}) {
	const { t } = useLingui();
	const [search, setSearch] = useState("");
	const shownValues = values.map(valueLabel).join(", ");
	const needle = search.trim().toLocaleLowerCase();
	// While open, the list only grows: a value no row holds, or one the URL brought
	// back, keeps its checkbox once unticked.
	const [offered, setOffered] = useState<string[]>();
	const arrived =
		offered === undefined
			? []
			: options.filter((option) => !offered.includes(option));
	if (open && offered === undefined) setOffered([...options]);
	if (open && arrived.length > 0) setOffered([...(offered ?? []), ...arrived]);
	if (!open && offered !== undefined) setOffered(undefined);
	const offer = offered === undefined ? options : [...offered, ...arrived];
	const matches = needle
		? offer.filter((option) =>
				valueLabel(option).toLocaleLowerCase().includes(needle),
			)
		: offer;
	const chosen = new Set(values);
	return (
		<FilterBarChip
			label={values.length === 0 ? field : t`${field} is ${shownValues}`}
			field={field}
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
						aria-label={t`Search ${field} values`}
						placeholder={t`Search values`}
						value={search}
						onChange={(event) => setSearch(event.target.value)}
					/>
				</InputGroup>
			</div>
			<ScrollArea className="flex max-h-80 min-h-0 flex-col border-t">
				<div className="flex flex-col py-1">
					{matches.map((option) => (
						<Label
							key={option}
							className="cursor-pointer gap-2.5 px-3 py-1.5 font-normal hover:bg-accent"
						>
							<Checkbox
								checked={chosen.has(option)}
								onCheckedChange={(on) =>
									onChange(
										on
											? offer.filter(
													(each) => each === option || chosen.has(each),
												)
											: values.filter((each) => each !== option),
									)
								}
							/>
							{valueLabel(option)}
						</Label>
					))}
					{note ??
						(matches.length === 0 && (
							<p className="px-3 py-1.5 text-muted-foreground">
								{t`No value matches.`}
							</p>
						))}
				</div>
			</ScrollArea>
		</FilterBarChip>
	);
}
