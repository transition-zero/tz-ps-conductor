import { useLingui } from "@lingui/react/macro";
import {
	type ComponentProps,
	type ReactElement,
	type ReactNode,
	useId,
	useState,
} from "react";
import { Checkbox } from "@/ui/checkbox";
import { SearchIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

export interface ColumnChecklistItem {
	id: string;
	name: string;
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
}) {
	const { t, i18n } = useLingui();
	const titleId = useId();
	const [query, setQuery] = useState("");
	const needle = query.trim().toLowerCase();
	const shown = groups.flatMap((group) => {
		const items = group.items.filter(
			(item) =>
				needle === "" ||
				item.search.some((text) => text.toLowerCase().includes(needle)),
		);
		const lead = needle === "" ? group.lead : undefined;
		return items.length > 0 || lead ? [{ ...group, items, lead }] : [];
	});
	const row = (item: ColumnChecklistItem, onChange?: () => void) => (
		<label
			key={item.id}
			htmlFor={`${titleId}-${item.id}`}
			title={item.hint}
			className={
				item.disabled
					? "flex h-7 cursor-not-allowed items-center gap-2 rounded-md ps-7 pe-2.5"
					: "flex h-7 cursor-pointer items-center gap-2 rounded-md ps-7 pe-2.5 hover:bg-accent"
			}
		>
			<Checkbox
				id={`${titleId}-${item.id}`}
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

	return (
		<Popover onOpenChange={(open) => !open && setQuery("")}>
			<PopoverTrigger disabled={disabled} render={trigger}>
				{children}
			</PopoverTrigger>
			<PopoverContent
				container={container}
				align="end"
				aria-labelledby={titleId}
				className="max-h-(--available-height) w-80 gap-1 rounded-2xl p-1.5"
			>
				<div className="flex items-baseline justify-between px-2.5 pt-1 pb-0.5">
					<span id={titleId} className="text-base font-semibold">
						{title}
					</span>
					<span className="text-sm text-muted-foreground tabular-nums">
						{count}
					</span>
				</div>
				<InputGroup variant="filled" className="mx-1 h-8 w-auto rounded-md">
					<InputGroupAddon className="ps-3 text-foreground-secondary">
						<SearchIcon />
					</InputGroupAddon>
					<InputGroupInput
						type="search"
						autoFocus
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t`Search columns`}
						aria-label={t`Search columns`}
					/>
				</InputGroup>
				<ScrollArea className="min-h-0 flex-1" viewportClassName="max-h-105">
					{/* The popover's width, so a long label truncates rather than widening the list. */}
					<div className="w-77">
						{shown.length === 0 && (
							<p className="px-3 py-4 text-muted-foreground">
								{t`No column matches “${needle}”.`}
							</p>
						)}
						{shown.map(({ label, items, lead, toggle = true }, index) => {
							const ticked = items.filter((item) => item.checked).length;
							const all = ticked === items.length;
							const counted = i18n.number(ticked);
							const of = i18n.number(items.length);
							return (
								<fieldset
									key={label}
									aria-label={label}
									className={index > 0 ? "border-t py-0.5" : "py-0.5"}
								>
									{items.length === 0 || !toggle ? (
										<p className="flex h-7 items-center px-2.5 font-medium">
											{label}
										</p>
									) : (
										<label
											htmlFor={`${titleId}-group-${label}`}
											className="flex h-7 cursor-pointer items-center gap-2 rounded-md px-2.5 hover:bg-accent"
										>
											<Checkbox
												id={`${titleId}-group-${label}`}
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
									{lead && row(lead)}
									{items.map((item) =>
										row(item, () => onCheck([item], !item.checked)),
									)}
								</fieldset>
							);
						})}
					</div>
				</ScrollArea>
				{footer && (
					<div className="-mx-1.5 border-t px-1.5 pt-1.5">{footer}</div>
				)}
			</PopoverContent>
		</Popover>
	);
}
