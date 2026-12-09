import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { SearchIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";

export interface ValueChecklistOption {
	value: string;
	label: string;
	// The checkbox's accessible name in place of the label and count, both of which it holds.
	name?: string;
	count?: number;
	// A CSS colour drawn as a dot before the label.
	swatch?: string;
	// Not a value but the lack of one, such as Empty.
	special?: boolean;
}

export interface ValueChecklistProps {
	field: string;
	options: readonly ValueChecklistOption[];
	ticked: (value: string) => boolean;
	onTick: (values: string[], on: boolean) => void;
	// Each row offers Only, and Enter in the search does the same for every match.
	onOnly?: (values: string[]) => void;
	// A box over the list ticks or unticks every option the search matches.
	tickAll?: boolean;
	// The most options drawn; the search finds the rest.
	limit?: number;
	// Shown under the list in place of "No value matches."
	note?: ReactNode;
	// Under the list while nothing is searched for.
	footer?: ReactNode;
}

const ROW = "cursor-pointer gap-2.5 px-3 py-1.5 font-normal hover:bg-accent";
const COUNT = "ms-auto text-muted-foreground tabular-nums";
// Rows with an Only button end in a fixed-width slot, so every count shares one right edge.
const WITH_ONLY = "flex items-center pe-2 hover:bg-accent";
const ONLY_WIDTH = "w-10 shrink-0";
const WITH_ONLY_LABEL = cn(ROW, "min-w-0 flex-1 hover:bg-transparent");

export function ValueOption({
	option: { label, name, count, swatch, special },
	ticked,
	onTick,
	onOnly,
}: {
	option: ValueChecklistOption;
	ticked: boolean;
	onTick: (on: boolean) => void;
	onOnly?: () => void;
}) {
	const { t, i18n } = useLingui();
	const row = (
		<>
			<Checkbox
				aria-label={name}
				checked={ticked}
				onCheckedChange={(next) => onTick(next)}
			/>
			{swatch !== undefined && (
				<span
					aria-hidden
					data-slot="swatch"
					className="size-2 shrink-0 rounded-full"
					style={{ backgroundColor: swatch }}
				/>
			)}
			<span
				className={cn(
					count !== undefined && "min-w-0 truncate",
					special && "text-muted-foreground italic",
				)}
				title={count === undefined ? undefined : label}
			>
				{label}
			</span>
			{count !== undefined && (
				<span className={COUNT}>{i18n.number(count)}</span>
			)}
		</>
	);
	if (onOnly === undefined) return <Label className={ROW}>{row}</Label>;
	return (
		<div className={cn(WITH_ONLY, "group/option")}>
			<Label className={WITH_ONLY_LABEL}>{row}</Label>
			<Button
				type="button"
				variant="ghost"
				size="xs"
				aria-label={t`Only ${name ?? label}`}
				className={cn(
					ONLY_WIDTH,
					"font-normal opacity-0 group-focus-within/option:opacity-100 group-hover/option:opacity-100 pointer-coarse:opacity-100",
				)}
				onClick={onOnly}
			>
				{t`Only`}
			</Button>
		</div>
	);
}

/** A searchable list of values to tick. */
export function ValueChecklist({
	field,
	options,
	ticked,
	onTick,
	onOnly,
	tickAll = false,
	limit = Number.POSITIVE_INFINITY,
	note,
	footer,
}: ValueChecklistProps) {
	const { t, i18n } = useLingui();
	const [search, setSearch] = useState("");
	const typed = search.trim();
	const needle = typed.toLocaleLowerCase();
	const matches = needle
		? options.filter(({ label }) => label.toLocaleLowerCase().includes(needle))
		: options;
	const on = tickAll ? matches.filter(({ value }) => ticked(value)).length : 0;
	const every = on === matches.length;
	return (
		<>
			<div className="p-2">
				<InputGroup variant={tickAll ? "filled" : undefined}>
					<InputGroupAddon>
						<SearchIcon />
					</InputGroupAddon>
					<InputGroupInput
						type="search"
						aria-label={t`Search ${field} values`}
						placeholder={t`Search values`}
						value={search}
						onChange={(event) => setSearch(event.target.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing || event.keyCode === 229)
								return;
							if (
								event.key !== "Enter" ||
								onOnly === undefined ||
								matches.length === 0 ||
								typed === ""
							)
								return;
							event.preventDefault();
							onOnly(matches.map(({ value }) => value));
						}}
					/>
				</InputGroup>
			</div>
			{tickAll && matches.length > 0 && (
				<TickAllRow withOnly={onOnly !== undefined}>
					<Checkbox
						checked={every}
						indeterminate={on > 0 && !every}
						onCheckedChange={() =>
							onTick(
								matches.map(({ value }) => value),
								!every,
							)
						}
					/>
					<span className="min-w-0 truncate">
						{typed === "" ? t`Select all` : t`Every match for "${typed}"`}
					</span>
					<span className={COUNT}>
						{i18n.number(
							typed === ""
								? matches.reduce((sum, { count = 0 }) => sum + count, 0)
								: matches.length,
						)}
					</span>
				</TickAllRow>
			)}
			<ScrollArea className="flex max-h-80 min-h-0 flex-col border-t">
				<div className="flex flex-col py-1">
					{matches.slice(0, limit).map((option) => (
						<ValueOption
							key={option.value}
							option={option}
							ticked={ticked(option.value)}
							onTick={(on) => onTick([option.value], on)}
							onOnly={onOnly && (() => onOnly([option.value]))}
						/>
					))}
					{matches.length > limit && (
						<p className="px-3 py-1.5 text-muted-foreground">
							{t`Search to see more values`}
						</p>
					)}
					{note ??
						(matches.length === 0 && (
							<p className="px-3 py-1.5 text-muted-foreground">
								{t`No value matches.`}
							</p>
						))}
				</div>
			</ScrollArea>
			{typed === ""
				? footer
				: tickAll && (
						<p className="px-3 pt-1 pb-2.5 text-muted-foreground">
							{t`Searching ticks or unticks every value that matches, in one step.`}
						</p>
					)}
		</>
	);
}

function TickAllRow({
	withOnly,
	children,
}: {
	withOnly: boolean;
	children: ReactNode;
}) {
	if (!withOnly) return <Label className={ROW}>{children}</Label>;
	return (
		<div className={WITH_ONLY}>
			<Label className={WITH_ONLY_LABEL}>{children}</Label>
			<span aria-hidden className={ONLY_WIDTH} />
		</div>
	);
}
