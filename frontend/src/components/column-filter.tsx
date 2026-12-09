import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useContext, useState } from "react";
import { PopupContainer } from "@/components/popup-container";
import {
	ValueChecklist,
	type ValueChecklistOption,
} from "@/components/value-checklist";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ListFilterIcon, XIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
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

/** A toolbar's chip for each filtered column, and Clear all for more than one. */
export function ColumnFilterChips({
	chips,
	onRemove,
	onClear,
	onEmptied,
}: {
	chips: readonly { key: string; label: string; text: string }[];
	onRemove: (key: string) => void;
	onClear: () => void;
	// The last chip has gone, and focus with it.
	onEmptied: () => void;
}) {
	const { t } = useLingui();
	if (chips.length === 0) return null;
	return (
		<div
			data-slot="column-filters"
			className="no-scrollbar scroll-fade-x flex min-w-24 items-center gap-1.5 overflow-x-auto"
		>
			<ul
				aria-label={t`Column filters`}
				className="flex shrink-0 items-center gap-1.5"
			>
				{chips.map(({ key, label, text }) => (
					<li
						key={key}
						className="flex h-7 max-w-64 shrink-0 items-center gap-1.5 rounded-full border border-brand/40 bg-brand/10 ps-3 pe-1 text-sm"
					>
						<span className="truncate font-medium">{label}</span>
						<span
							title={text}
							className="min-w-0 truncate text-foreground-secondary"
						>
							{text}
						</span>
						<button
							type="button"
							aria-label={t`Remove the ${label} filter`}
							onClick={(event) => {
								const chip = event.currentTarget.closest("li");
								const next =
									chip?.nextElementSibling ?? chip?.previousElementSibling;
								next?.querySelector("button")?.focus();
								onRemove(key);
								if (!next) onEmptied();
							}}
							className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
						>
							<XIcon className="size-3" />
						</button>
					</li>
				))}
			</ul>
			{chips.length > 1 && (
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
			)}
		</div>
	);
}
