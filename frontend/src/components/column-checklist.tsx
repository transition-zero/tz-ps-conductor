import { useLingui } from "@lingui/react/macro";
import {
	type ComponentProps,
	type ReactElement,
	type ReactNode,
	type Ref,
	useId,
	useState,
} from "react";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/ui/checkbox";
import { SearchIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

export interface ColumnChecklistItem {
	id: string;
	name: ReactNode;
	/** Beside the name, fainter: a display name or a unit. */
	detail?: string | null;
	/** The checkbox's accessible name. */
	label: string;
	checked: boolean;
	disabled?: boolean;
	/** At the row's end, as "Required". */
	note?: string;
	/** The row's tooltip. */
	hint?: string;
	/** The texts the search matches. */
	search: readonly string[];
}

export interface ColumnChecklistGroup {
	label: string;
	items: readonly ColumnChecklistItem[];
	/** A row shown first while the list is unfiltered, not counted or ticked with the group. */
	lead?: ColumnChecklistItem;
	/** Whether the group's label ticks and unticks all of it. */
	toggle?: boolean;
}

/** Whether any of `texts` holds the search, as typed into {@link ColumnChecklistSearch}. */
export function columnChecklistMatch(query: string, texts: readonly string[]) {
	const needle = query.trim().toLowerCase();
	return (
		needle === "" || texts.some((text) => text.toLowerCase().includes(needle))
	);
}

export function ColumnChecklistSearch({
	value,
	onChange,
	autoFocus,
	className,
}: {
	value: string;
	onChange: (value: string) => void;
	autoFocus?: boolean;
	className?: string;
}) {
	const { t } = useLingui();
	return (
		<InputGroup
			variant="filled"
			className={cn("h-8 w-auto shrink-0 rounded-md", className)}
		>
			<InputGroupAddon className="ps-3 text-foreground-secondary">
				<SearchIcon />
			</InputGroupAddon>
			<InputGroupInput
				type="search"
				autoFocus={autoFocus}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				placeholder={t`Search columns`}
				aria-label={t`Search columns`}
			/>
		</InputGroup>
	);
}

export function ColumnChecklistRow({
	ref,
	id,
	item,
	handle,
	className,
	onChange,
	onAnimationEnd,
}: {
	ref?: Ref<HTMLLabelElement>;
	id: string;
	item: ColumnChecklistItem;
	/** Before the checkbox, in place of the row's indent. */
	handle?: ReactNode;
	className?: string;
	onChange?: () => void;
	onAnimationEnd?: () => void;
}) {
	return (
		<label
			ref={ref}
			htmlFor={id}
			title={item.hint}
			onAnimationEnd={onAnimationEnd}
			className={cn(
				"flex h-7 items-center gap-2 rounded-md pe-2.5",
				handle ? "ps-0" : "ps-7",
				item.disabled ? "cursor-not-allowed" : "cursor-pointer hover:bg-accent",
				className,
			)}
		>
			{handle}
			<Checkbox
				id={id}
				aria-label={item.label}
				checked={item.checked}
				disabled={item.disabled}
				onCheckedChange={onChange}
			/>
			<span className="min-w-0 flex-1 truncate">{item.name}</span>
			{item.detail && (
				<span className="max-w-36 shrink-0 truncate text-xs text-foreground-faint">
					{item.detail}
				</span>
			)}
			{item.note && (
				<span className="shrink-0 text-xs text-muted-foreground">
					{item.note}
				</span>
			)}
		</label>
	);
}

/** The groups of columns matching `query`, scrolling; `lead` heads the list above them. */
export function ColumnChecklistList({
	query,
	groups,
	onCheck,
	lead,
	className,
	viewportClassName,
	contentClassName,
}: {
	query: string;
	groups: readonly ColumnChecklistGroup[];
	onCheck: (items: readonly ColumnChecklistItem[], checked: boolean) => void;
	lead?: { label: string; children: ReactNode };
	className?: string;
	viewportClassName?: string;
	contentClassName?: string;
}) {
	const { t, i18n } = useLingui();
	const id = useId();
	const needle = query.trim();
	const shown = groups.flatMap((group) => {
		const items = group.items.filter((item) =>
			columnChecklistMatch(query, item.search),
		);
		const first = needle === "" ? group.lead : undefined;
		return items.length > 0 || first ? [{ ...group, items, lead: first }] : [];
	});
	const sections = lead ? [lead, ...shown] : shown;
	return (
		<ScrollArea className={className} viewportClassName={viewportClassName}>
			<div className={contentClassName}>
				{sections.length === 0 && needle !== "" && (
					<p className="px-3 py-4 text-muted-foreground">
						{t`No column matches “${needle}”.`}
					</p>
				)}
				{lead && (
					<fieldset aria-label={lead.label} className="min-w-0 py-0.5">
						<p className="flex h-7 items-center px-2.5 font-medium">
							{lead.label}
						</p>
						{lead.children}
					</fieldset>
				)}
				{shown.map(({ label, items, lead: first, toggle = true }, index) => {
					const ticked = items.filter((item) => item.checked).length;
					const all = ticked === items.length;
					const counted = i18n.number(ticked);
					const of = i18n.number(items.length);
					return (
						<fieldset
							key={label}
							aria-label={label}
							className={cn(
								"min-w-0 py-0.5",
								(index > 0 || lead) && "border-t",
							)}
						>
							{items.length === 0 || !toggle ? (
								<p className="flex h-7 items-center px-2.5 font-medium">
									{label}
								</p>
							) : (
								<label
									htmlFor={`${id}-group-${label}`}
									className="flex h-7 cursor-pointer items-center gap-2 rounded-md px-2.5 hover:bg-accent"
								>
									<Checkbox
										id={`${id}-group-${label}`}
										aria-label={t`Show all ${label} columns`}
										checked={all}
										indeterminate={!all && ticked > 0}
										onCheckedChange={(checked) => onCheck(items, checked)}
									/>
									<span className="flex-1 font-medium">{label}</span>
									<span className="text-xs text-muted-foreground tabular-nums">
										{t`${counted} of ${of}`}
									</span>
								</label>
							)}
							{first && (
								<ColumnChecklistRow id={`${id}-${first.id}`} item={first} />
							)}
							{items.map((item) => (
								<ColumnChecklistRow
									key={item.id}
									id={`${id}-${item.id}`}
									item={item}
									onChange={() => onCheck([item], !item.checked)}
								/>
							))}
						</fieldset>
					);
				})}
			</div>
		</ScrollArea>
	);
}

/** A searchable checklist of columns in groups, in a popover opened by `trigger`. */
export function ColumnChecklist({
	trigger,
	children,
	disabled = false,
	container,
	title,
	count,
	groups,
	onCheck,
	footer,
	header,
	open,
	onOpenChange,
}: {
	trigger: ReactElement;
	children: ReactNode;
	disabled?: boolean;
	container?: ComponentProps<typeof PopoverContent>["container"];
	title: string;
	/** Beside the title, as "5 of 24 shown". */
	count: string;
	groups: readonly ColumnChecklistGroup[];
	onCheck: (items: readonly ColumnChecklistItem[], checked: boolean) => void;
	footer?: ReactNode;
	/** Above the title, with a rule under it. */
	header?: ReactNode;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}) {
	const titleId = useId();
	const [query, setQuery] = useState("");
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				if (!next) setQuery("");
				onOpenChange?.(next);
			}}
		>
			<PopoverTrigger disabled={disabled} render={trigger}>
				{children}
			</PopoverTrigger>
			<PopoverContent
				container={container}
				align="end"
				aria-labelledby={titleId}
				className="max-h-(--available-height) w-80 gap-1 rounded-2xl p-1.5"
			>
				{header && (
					<>
						{header}
						<div className="-mx-1.5 my-1 border-t" />
					</>
				)}
				<div className="flex items-baseline justify-between px-2.5 pt-1 pb-0.5">
					<span id={titleId} className="text-base font-semibold">
						{title}
					</span>
					<span className="text-sm text-muted-foreground tabular-nums">
						{count}
					</span>
				</div>
				<ColumnChecklistSearch
					autoFocus
					value={query}
					onChange={setQuery}
					className="mx-1"
				/>
				<ColumnChecklistList
					query={query}
					groups={groups}
					onCheck={onCheck}
					className="min-h-0 flex-1"
					viewportClassName="max-h-105"
					// The popover's width, so a long label truncates rather than widening the list.
					contentClassName="w-77"
				/>
				{footer && (
					<div className="-mx-1.5 border-t px-1.5 pt-1.5">{footer}</div>
				)}
			</PopoverContent>
		</Popover>
	);
}
