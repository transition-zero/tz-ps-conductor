import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useContext, useId } from "react";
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

export interface ViewPickerProps {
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
}: Omit<ViewPickerProps, "onSave" | "onRename"> & {
	// Asks for a name: a new view's where `renaming` is undefined.
	onName: (renaming: SavedView | undefined) => void;
}) {
	const { t, i18n } = useLingui();
	const container = useContext(PopupContainer);
	const id = useId();
	const { labelOf } = useViewLabels();
	const name = matched && labelOf(matched[0] ?? "custom");
	const title = name === undefined ? t`View` : t`View: ${name}`;
	const item = (entry: ViewPickerEntry) => {
		const { view, count, reason } = entry;
		const label = labelOf(view);
		// A saved view's name may hold a space, which would split the reference.
		const described = `${id}-${entries.indexOf(entry)}`;
		if (count === undefined)
			return (
				<DropdownMenuCheckboxItem
					key={view}
					checked={false}
					disabled
					aria-label={label}
					aria-describedby={reason === undefined ? undefined : described}
					className="flex-col items-start gap-0 data-disabled:opacity-100"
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
			);
		const own = isSaved(view)
			? saved.find((each) => each.name === savedName(view))
			: undefined;
		const choice = (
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
							"group-focus-within/view:hidden group-hover/view:hidden",
					)}
				>
					{i18n.number(count)}
				</DropdownMenuShortcut>
			</DropdownMenuCheckboxItem>
		);
		if (own === undefined) return choice;
		// Shown while the row is hovered or holds the focus, so moving along the menu
		// with the keyboard reaches them.
		const action =
			"size-7 shrink-0 justify-center p-0 opacity-0 group-focus-within/view:opacity-100 group-hover/view:opacity-100";
		return (
			<div key={view} className="group/view flex items-center gap-0.5">
				{choice}
				<DropdownMenuItem
					aria-label={t`Rename ${own.name}`}
					title={t`Rename ${own.name}`}
					className={action}
					onClick={() => onName(own)}
				>
					<PencilIcon />
				</DropdownMenuItem>
				<DropdownMenuItem
					aria-label={t`Delete ${own.name}`}
					title={t`Delete ${own.name}`}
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
			<ChevronDown className="size-3.5 text-muted-foreground" />
		</>
	);
	const field = "w-full justify-start gap-2 px-2.5 font-normal";
	return (
		<div className="grid gap-0.5 px-1 pt-1">
			{disabledReason === undefined ? (
				<DropdownMenu>
					<DropdownMenuTrigger
						disabled={disabled}
						render={
							<Button
								variant="outline"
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
