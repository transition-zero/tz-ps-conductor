import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useContext, useEffect, useId, useState } from "react";
import { PopupContainer } from "@/components/popup-container";
import {
	type ColumnView,
	isSaved,
	type SavedViewId,
	savedName,
} from "@/features/components/column-views";
import type { SaveViewDialogProps } from "@/features/components/save-view-dialog";
import type { SavedView } from "@/features/components/use-saved-views";
import { useViewLabels } from "@/features/components/use-view-labels";
import type { UsageGrid } from "@/features/product-tips/grid-usage";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDown, PencilIcon, PlusIcon, Trash2Icon } from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export type PickedView = ColumnView | "default" | SavedViewId;

export interface ViewPickerEntry {
	view: PickedView;
	// The grid's columns under the view, Name among them; undefined where it cannot be
	// picked, `reason` then saying why where something does.
	count: number | undefined;
	reason?: string;
}

export interface ColumnViewsProps {
	// Names the grid and the type it shows in usage events.
	usage: { grid: UsageGrid; componentType: string };
	// Every view whose columns are those shown, the field naming the first; none
	// reads Custom. Undefined until the grid's columns are known, naming no view.
	matched: readonly PickedView[] | undefined;
	entries: readonly ViewPickerEntry[];
	saved: readonly SavedView[];
	disabled: boolean;
	// Why it cannot be opened, where a failed read is the cause; shown in a tooltip.
	disabledReason?: string;
	onPick: (view: PickedView) => void;
	onSave: SaveViewDialogProps["onSave"];
	onRename: SaveViewDialogProps["onRename"];
	onDelete: (view: SavedView) => void;
}

export function ViewPicker({
	matched,
	entries,
	saved,
	disabled,
	disabledReason,
	onPick,
	onDelete,
	onName,
}: Omit<ColumnViewsProps, "onSave" | "onRename"> & {
	// Asks for a name: a new view's where `renaming` is undefined.
	onName: (renaming: SavedView | undefined) => void;
}) {
	const { t, i18n } = useLingui();
	const container = useContext(PopupContainer);
	const id = useId();
	const { labelOf } = useViewLabels();
	const name = matched && labelOf(matched[0] ?? "custom");
	const title = name === undefined ? t`View` : t`View: ${name}`;
	// Each saved view as the open menu first listed it, so Rename and Delete refuse a
	// view another tab changes meanwhile rather than act on it in its new form.
	const [listed, setListed] = useState(saved);
	useEffect(
		() =>
			setListed((before) => {
				const added = saved.filter(
					(each) => !before.some((had) => had.name === each.name),
				);
				return added.length === 0 ? before : [...before, ...added];
			}),
		[saved],
	);
	const item = (entry: ViewPickerEntry) => {
		const { view, count, reason } = entry;
		const label = labelOf(view);
		// A saved view's name may hold a space, which would split the reference.
		const described = `${id}-${entries.indexOf(entry)}`;
		const named = isSaved(view) ? savedName(view) : undefined;
		const own =
			named === undefined
				? undefined
				: listed.find((each) => each.name === named);
		const choice =
			count === undefined ? (
				<DropdownMenuCheckboxItem
					key={view}
					checked={false}
					disabled
					aria-label={label}
					aria-describedby={reason === undefined ? undefined : described}
					className={cn(
						"flex-col items-start gap-0 data-disabled:opacity-100",
						own !== undefined && "min-w-0 flex-1",
					)}
				>
					<span
						className="pointer-events-auto max-w-full truncate opacity-50"
						title={label}
					>
						{label}
					</span>
					{reason !== undefined && (
						<span id={described} className="text-xs text-muted-foreground">
							{reason}
						</span>
					)}
				</DropdownMenuCheckboxItem>
			) : (
				<DropdownMenuCheckboxItem
					key={view}
					checked={matched?.includes(view) ?? false}
					onCheckedChange={() => onPick(view)}
					closeOnClick
					aria-label={plural(count, {
						one: `${label}, # column`,
						other: `${label}, # columns`,
					})}
					className={own === undefined ? undefined : "min-w-0 flex-1"}
				>
					<span className="min-w-0 truncate" title={label}>
						{label}
					</span>
					<DropdownMenuShortcut
						aria-hidden
						className={cn(
							"me-5 tracking-normal tabular-nums",
							own !== undefined &&
								"group-focus-within/view:hidden group-hover/view:hidden group-has-data-highlighted/view:hidden pointer-coarse:hidden",
						)}
					>
						{i18n.number(count)}
					</DropdownMenuShortcut>
				</DropdownMenuCheckboxItem>
			);
		if (own === undefined) return choice;
		const { name: viewName } = own;
		// Shown while the row is hovered or holds the focus, so moving along the menu
		// with the keyboard reaches them, and always on a touch screen, which cannot
		// hover and would otherwise tap them unseen.
		const action =
			"pointer-events-none size-7 shrink-0 justify-center p-0 opacity-0 group-hover/view:pointer-events-auto group-hover/view:opacity-100 group-focus-within/view:pointer-events-auto group-focus-within/view:opacity-100 group-has-data-highlighted/view:pointer-events-auto group-has-data-highlighted/view:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100";
		return (
			<div key={view} className="group/view flex items-center gap-0.5">
				{choice}
				<DropdownMenuItem
					aria-label={t`Rename ${viewName}`}
					title={t`Rename ${viewName}`}
					className={action}
					onClick={() => onName(own)}
				>
					<PencilIcon />
				</DropdownMenuItem>
				<DropdownMenuItem
					aria-label={t`Delete ${viewName}`}
					title={t`Delete ${viewName}`}
					className={action}
					onClick={() => onDelete(own)}
				>
					<Trash2Icon />
				</DropdownMenuItem>
			</div>
		);
	};
	const builtIn = [
		...entries.filter((each) => each.view === "default"),
		...entries.filter((each) => each.view !== "default" && !isSaved(each.view)),
	];
	const savedEntries = entries.filter((each) => isSaved(each.view));
	const face = (
		<>
			<span className="text-muted-foreground">
				{t({
					message: "View",
					context: "Followed by the name of the column view in use",
				})}
			</span>
			<span
				className={cn(
					"min-w-0 flex-1 truncate text-start font-medium",
					matched?.length === 0 && "font-normal italic",
				)}
			>
				{name}
			</span>
			<ChevronDown className="size-3.75 text-muted-foreground" />
		</>
	);
	const field =
		"w-full justify-start gap-2 rounded-lg bg-card px-3 font-normal hover:border-foreground/30 hover:bg-card aria-expanded:border-ring aria-expanded:bg-card aria-expanded:ring-2 aria-expanded:ring-ring/20 dark:bg-card dark:hover:bg-card";
	return (
		<div className="grid gap-0.5">
			{disabledReason === undefined ? (
				<DropdownMenu
					onOpenChange={(open) => {
						if (open) setListed(saved);
					}}
				>
					<DropdownMenuTrigger
						disabled={disabled}
						render={
							<Button
								variant="outline"
								size="lg"
								aria-label={title}
								title={title}
								className={field}
							/>
						}
					>
						{face}
					</DropdownMenuTrigger>
					<DropdownMenuContent
						container={container}
						align="start"
						className="w-(--anchor-width)"
					>
						<DropdownMenuGroup>
							<DropdownMenuLabel>{t`View`}</DropdownMenuLabel>
							{builtIn.map(item)}
						</DropdownMenuGroup>
						{savedEntries.length > 0 && (
							<DropdownMenuGroup>
								<DropdownMenuLabel>{t`Saved views`}</DropdownMenuLabel>
								{savedEntries.map(item)}
							</DropdownMenuGroup>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
			) : (
				// A native disabled button takes no focus or pointer, so the reason could
				// not be reached; this one stays focusable and names it in a tooltip.
				<>
					<span id={`${id}-reason`} hidden>
						{disabledReason}
					</span>
					<Tooltip>
						<TooltipTrigger
							render={
								<Button
									variant="outline"
									size="lg"
									disabled
									focusableWhenDisabled
									aria-label={title}
									aria-describedby={`${id}-reason`}
									className={cn(field, "aria-disabled:opacity-50")}
								/>
							}
						>
							{face}
						</TooltipTrigger>
						<TooltipContent container={container}>
							{disabledReason}
						</TooltipContent>
					</Tooltip>
				</>
			)}
			{matched?.length === 0 && !disabled && (
				<Button
					variant="ghost"
					onClick={() => onName(undefined)}
					className="w-full justify-start gap-2 px-2.5 text-primary"
				>
					<PlusIcon />
					{t`Save current columns as a view…`}
				</Button>
			)}
		</div>
	);
}
