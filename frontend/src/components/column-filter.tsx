import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	type ReactNode,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { PopupContainer } from "@/components/popup-container";
import {
	ValueChecklist,
	type ValueChecklistOption,
} from "@/components/value-checklist";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ListFilterIcon, XIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";
import { Toggle } from "@/ui/toggle";

/** A grid header's filter icon, which opens `children` in a popover. */
export function ColumnFilterButton({
	label,
	filtered,
	children,
}: {
	label: string;
	filtered: boolean;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const container = useContext(PopupContainer);
	const name = filtered ? t`Filter ${label}, filtered` : t`Filter ${label}`;
	return (
		<Popover>
			<PopoverTrigger
				render={
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={name}
						title={name}
						data-filtered={filtered ? "" : undefined}
						// A grid header sorts on a click that reaches it.
						onClick={(event) => event.stopPropagation()}
						className={cn(
							"relative",
							filtered &&
								"bg-brand/10 text-brand hover:bg-brand/15 hover:text-brand aria-expanded:bg-brand/15 aria-expanded:text-brand",
						)}
					/>
				}
			>
				<ListFilterIcon className="size-3.5" />
				{filtered && (
					<span
						aria-hidden
						data-slot="dot"
						className="absolute -end-0.5 -top-0.5 size-1.5 rounded-full bg-brand ring-2 ring-background"
					/>
				)}
			</PopoverTrigger>
			<PopoverContent
				container={container}
				align="start"
				aria-label={t`Filter ${label}`}
				// React passes the popover's events to the grid around its trigger, whose own
				// right-click menu would open over the search box.
				onContextMenu={(event) => event.stopPropagation()}
				className="gap-0 p-0"
			>
				{children}
			</PopoverContent>
		</Popover>
	);
}

export function ColumnFilterTitle({
	label,
	unit = null,
	shown,
	total,
}: {
	label: string;
	unit?: string | null;
	// The rows every filter leaves, out of all of them.
	shown: number;
	total: number;
}) {
	const { i18n } = useLingui();
	const count = i18n.number(shown);
	return (
		<div className="flex items-baseline justify-between gap-3 px-3 pt-2.5">
			<span className="min-w-0 truncate">
				<span className="font-semibold">{label}</span>
				{unit !== null && (
					<span className="text-muted-foreground"> {unit}</span>
				)}
			</span>
			<span className="shrink-0 text-muted-foreground tabular-nums">
				{plural(total, {
					one: `${count} of # row`,
					other: `${count} of # rows`,
				})}
			</span>
		</div>
	);
}

export function ColumnFilterClear({
	disabled,
	onClick,
}: {
	disabled: boolean;
	onClick: () => void;
}) {
	const { t } = useLingui();
	return (
		<Button
			variant="ghost"
			size="sm"
			disabled={disabled}
			focusableWhenDisabled
			onClick={onClick}
			className="font-normal aria-disabled:pointer-events-none aria-disabled:opacity-50"
		>
			<XIcon />
			{t`Clear filter`}
		</Button>
	);
}

// The most values a checklist draws.
const LISTED = 200;

export function ColumnFilterChecklist({
	label,
	options,
	shown,
	total,
	ticked,
	filtered,
	onTick,
	onOnly,
	onClear,
}: {
	label: string;
	options: readonly ValueChecklistOption[];
	// The rows every filter leaves, out of all of them.
	shown: number;
	total: number;
	ticked: (value: string) => boolean;
	filtered: boolean;
	onTick: (values: string[], on: boolean) => void;
	onOnly: (values: string[]) => void;
	onClear: () => void;
}) {
	const { t } = useLingui();
	// The options ticked when Only selected was pressed, so one unticked since stays.
	const [only, setOnly] = useState<ReadonlySet<string>>();
	return (
		<>
			<ColumnFilterTitle label={label} shown={shown} total={total} />
			<ValueChecklist
				field={label}
				options={
					only === undefined
						? options
						: options.filter(({ value }) => only.has(value))
				}
				ticked={ticked}
				onTick={onTick}
				onOnly={onOnly}
				tickAll
				limit={LISTED}
				footer={
					<div className="flex items-center justify-between gap-2 border-t p-1.5">
						<Toggle
							size="sm"
							pressed={only !== undefined}
							onPressedChange={(next) =>
								setOnly(
									next
										? new Set(options.map(({ value }) => value).filter(ticked))
										: undefined,
								)
							}
							className="font-normal text-foreground-secondary hover:bg-accent data-pressed:bg-foreground/10 data-pressed:shadow-none"
						>
							{t`Only selected`}
						</Toggle>
						<ColumnFilterClear
							disabled={!filtered}
							onClick={() => {
								setOnly(undefined);
								onClear();
							}}
						/>
					</div>
				}
			/>
		</>
	);
}

interface Chip {
	key: string;
	label: string;
	text: string;
}

function RemoveChip({
	label,
	onRemove,
}: {
	label: string;
	onRemove: (button: HTMLElement) => void;
}) {
	const { t } = useLingui();
	return (
		<button
			type="button"
			aria-label={t`Remove the ${label} filter`}
			onClick={(event) => onRemove(event.currentTarget)}
			className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
		>
			<XIcon className="size-3" />
		</button>
	);
}

interface Fold {
	// How many chips show before "+N".
	inline: number;
	full?: boolean;
	clear?: boolean;
}

// From the widest. Two chips lose Clear all before their text, as each has its ✕.
const foldsOf = (count: number): Fold[] => [
	{ inline: count, full: true, clear: count > 1 },
	...(count === 2 ? [{ inline: count, full: true }] : []),
	{ inline: count, clear: count > 2 },
	...[2, 1, 0].filter((inline) => inline < count).map((inline) => ({ inline })),
];

/**
 * A toolbar's chip for each filtered column, and Clear all for more than one. They fold
 * to the width they are given, down to a "+N" that lists them all.
 */
export function ColumnFilterChips({
	chips,
	onRemove,
	onClear,
	onEmptied,
}: {
	chips: readonly Chip[];
	onRemove: (key: string) => void;
	onClear: () => void;
	// The last chip has gone, and focus with it.
	onEmptied: () => void;
}) {
	const { t, i18n } = useLingui();
	const container = useContext(PopupContainer);
	const [open, setOpen] = useState(false);
	const [fold, setFold] = useState({ level: 0, chips });
	// Held while the list is open, as its "+N" could go.
	if (!open && fold.chips !== chips) setFold({ level: 0, chips });
	const folds = foldsOf(fold.chips.length);
	const { full, clear, ...at } = folds[fold.level] ?? { inline: 0 };
	const room = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const more = useRef<HTMLButtonElement>(null);
	// The list closed on a press or a focus elsewhere, which keeps the focus it took, until
	// the chips have settled from that close.
	const pressedAway = useRef(false);
	// Read before the chips fold, as a focused control that folds away drops its focus.
	const focused = useRef(false);
	if (content.current?.contains(document.activeElement)) focused.current = true;
	const lastControl = () =>
		more.current ??
		[...(content.current?.querySelectorAll<HTMLElement>("li button") ?? [])].at(
			-1,
		) ??
		null;
	useLayoutEffect(() => {
		const box = room.current;
		if (open || box === null) return;
		if (fold.level < folds.length - 1 && box.scrollWidth > box.clientWidth) {
			setFold({ ...fold, level: fold.level + 1 });
			return;
		}
		if (
			focused.current &&
			!pressedAway.current &&
			document.activeElement === document.body
		)
			lastControl()?.focus();
		focused.current = false;
		pressedAway.current = false;
	});
	const any = chips.length > 0;
	// The list goes with the chips, without closing, and would be open on the next one.
	if (!any && open) setOpen(false);
	useEffect(() => {
		const box = room.current;
		const held = content.current;
		if (!any || box === null || held === null) return;
		// The content's own size changes when its font loads.
		const watch = new ResizeObserver(() => {
			if (!open) setFold((was) => ({ ...was, level: 0 }));
			// With no chip beside it, "+N" has nothing left to fold.
			else if (held.querySelector("li") && box.scrollWidth > box.clientWidth) {
				// The fold redraws "+N" before the closing list would focus it.
				more.current?.focus();
				setOpen(false);
			}
		});
		watch.observe(box);
		watch.observe(held);
		return () => watch.disconnect();
	}, [any, open]);
	if (!any) return null;

	const inline = chips.slice(
		0,
		open ? Math.min(at.inline, chips.length - 1) : at.inline,
	);
	const folded = chips.length - inline.length;
	const shownFolded = i18n.number(folded);
	const remove = (key: string) => (button: HTMLElement) => {
		const chip = button.closest("li");
		const next = chip?.nextElementSibling ?? chip?.previousElementSibling;
		(next?.querySelector("button") ?? more.current)?.focus();
		onRemove(key);
		if (chips.length === 1) onEmptied();
	};
	const clearAll = (
		<Button
			variant="ghost"
			size="sm"
			onClick={() => {
				onClear();
				onEmptied();
			}}
		>
			{t`Clear all`}
		</Button>
	);
	return (
		<div
			ref={room}
			data-slot="column-filters"
			className="flex w-11 shrink-0 grow items-center overflow-hidden"
		>
			<div ref={content} className="flex shrink-0 items-center gap-1.5">
				{inline.length > 0 && (
					<ul
						aria-label={t`Column filters`}
						className="flex shrink-0 items-center gap-1.5"
					>
						{inline.map(({ key, label, text }) => (
							<li
								key={key}
								title={full ? undefined : text}
								className="flex h-7 max-w-64 shrink-0 items-center gap-1.5 rounded-full border border-brand/40 bg-brand/10 ps-3 pe-1 text-sm"
							>
								<span className="max-w-36 shrink-0 truncate font-medium">
									{label}
								</span>
								<span
									title={full ? text : undefined}
									className={
										full
											? "min-w-0 truncate text-foreground-secondary"
											: "sr-only"
									}
								>
									{text}
								</span>
								<RemoveChip label={label} onRemove={remove(key)} />
							</li>
						))}
					</ul>
				)}
				{folded > 0 && (
					<Popover
						open={open}
						onOpenChange={(next, { reason, event }) => {
							const to =
								event instanceof FocusEvent ? event.relatedTarget : null;
							pressedAway.current =
								!next &&
								(reason === "outside-press" ||
									(reason === "focus-out" &&
										to instanceof Node &&
										content.current?.contains(to) === false));
							setOpen(next);
						}}
					>
						<PopoverTrigger
							ref={more}
							render={
								<Button
									variant="outline"
									size="sm"
									aria-label={plural(folded, {
										one: "+# more column filter",
										other: "+# more column filters",
									})}
									className="min-w-9 rounded-full px-2 tabular-nums focus-visible:ring-inset"
								/>
							}
						>
							{t`+${shownFolded}`}
						</PopoverTrigger>
						<PopoverContent
							container={container}
							align="start"
							aria-label={t`All column filters`}
							// The layout effect is already bringing focus back as the chips fold.
							finalFocus={() =>
								!pressedAway.current && !focused.current && lastControl()
							}
							className="gap-0 p-0"
						>
							<ScrollArea className="flex max-h-72 min-h-0 flex-col">
								<ul
									aria-label={t`All column filters`}
									className="flex flex-col p-1.5"
								>
									{chips.map(({ key, label, text }) => (
										<li
											key={key}
											className="flex min-h-7 items-center gap-2 ps-1.5 text-sm"
										>
											<span className="min-w-0 flex-1 wrap-anywhere">
												<span className="font-medium">{label}</span>{" "}
												<span className="text-foreground-secondary">
													{text}
												</span>
											</span>
											<RemoveChip label={label} onRemove={remove(key)} />
										</li>
									))}
								</ul>
							</ScrollArea>
							{chips.length > 1 && (
								<div className="flex justify-end border-t p-1.5">
									{clearAll}
								</div>
							)}
						</PopoverContent>
					</Popover>
				)}
				{clear && clearAll}
			</div>
		</div>
	);
}
