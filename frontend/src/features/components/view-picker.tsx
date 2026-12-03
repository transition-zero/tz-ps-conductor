import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useContext, useId, useState } from "react";
import { PopupContainer } from "@/components/popup-container";
import {
	type ColumnView,
	isSaved,
	type SavedViewId,
	savedName,
} from "@/features/components/column-views";
import {
	SaveViewDialog,
	type SaveViewDialogProps,
	type SaveViewNaming,
} from "@/features/components/save-view-dialog";
import type { SavedView } from "@/features/components/use-saved-views";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDown, LayersIcon } from "@/ui/icons";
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
	// Every view whose columns are those shown, the trigger naming the first; none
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
	// A toolbar that holds more and does not wrap drops the view's name and the chevron
	// below 36rem.
	crowded?: boolean;
}

export function ViewPicker({
	matched,
	entries,
	saved,
	disabled,
	disabledReason,
	onPick,
	onSave,
	onRename,
	onDelete,
	crowded = false,
}: ViewPickerProps) {
	const { t, i18n } = useLingui();
	const container = useContext(PopupContainer);
	const id = useId();
	const [naming, setNaming] = useState<SaveViewNaming>({
		renaming: undefined,
		serial: 0,
	});
	const [dialogOpen, setDialogOpen] = useState(false);
	// The saved views as an open submenu lists them, so a view another tab changes
	// meanwhile is refused rather than acted on in its new form.
	const [listed, setListed] = useState(saved);
	// An open submenu stays while another tab deletes the last view it lists.
	const [submenuOpen, setSubmenuOpen] = useState(false);
	const openDialog = (renaming: SavedView | undefined) => {
		setNaming(({ serial }) => ({ renaming, serial: serial + 1 }));
		setDialogOpen(true);
	};
	const labels: Record<ColumnView | "default" | "custom", string> = {
		essential: t`Essential`,
		unitCommitment: t`Unit Commitment`,
		modified: t`Modified`,
		results: t`Results`,
		statistics: t`Statistics`,
		default: t`Default columns`,
		custom: t`Custom`,
	};
	const labelOf = (view: PickedView | "custom") =>
		isSaved(view) ? savedName(view) : labels[view];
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
		return (
			<DropdownMenuCheckboxItem
				key={view}
				checked={matched?.includes(view) ?? false}
				onCheckedChange={() => onPick(view)}
				closeOnClick
				aria-label={plural(count, {
					one: `${label}, # column`,
					other: `${label}, # columns`,
				})}
			>
				<span className="min-w-0 truncate" title={label}>
					{label}
				</span>
				<DropdownMenuShortcut
					aria-hidden
					className="me-5 tracking-normal tabular-nums"
				>
					{i18n.number(count)}
				</DropdownMenuShortcut>
			</DropdownMenuCheckboxItem>
		);
	};
	const views = entries.filter(
		(each) => each.view !== "default" && !isSaved(each.view),
	);
	const savedEntries = entries.filter((each) => isSaved(each.view));
	const reset = entries.find((each) => each.view === "default");
	const eachSaved = (
		label: string,
		itemLabel: (name: string) => string,
		act: (view: SavedView) => void,
	) => (
		<DropdownMenuSub
			onOpenChange={(open) => {
				if (open) setListed(saved);
				setSubmenuOpen(open);
			}}
		>
			<DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
			<DropdownMenuSubContent>
				{listed.map((each) => (
					<DropdownMenuItem
						key={each.name}
						aria-label={itemLabel(each.name)}
						title={each.name}
						onClick={() => act(each)}
					>
						<span className="max-w-60 truncate">{each.name}</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
	// Without `crowded` the toolbar wraps rather than shrinks, so the words go below
	// 56rem, before they would push the row onto a second line.
	const words = crowded
		? "@max-3xl/toolbar:sr-only"
		: "@max-4xl/toolbar:sr-only";
	const face = (
		<>
			<LayersIcon />
			{name === undefined ? (
				<span className={words}>{t`View`}</span>
			) : (
				<>
					<span className={cn("text-muted-foreground", words)}>
						{t({
							message: "View:",
							context: "Followed by the name of the column view in use",
						})}
					</span>
					<span
						className={cn(
							"max-w-32 truncate",
							crowded ? "@max-xl/toolbar:sr-only" : words,
						)}
					>
						{name}
					</span>
				</>
			)}
			<ChevronDown
				className={cn(
					"size-3.5 text-muted-foreground",
					crowded && "@max-xl/toolbar:hidden",
				)}
			/>
		</>
	);
	// A native disabled button takes no focus or pointer, so the reason could not be
	// reached; this one stays focusable and names it in a tooltip.
	if (disabledReason !== undefined)
		return (
			<>
				<span id={`${id}-reason`} hidden>
					{disabledReason}
				</span>
				<Tooltip>
					<TooltipTrigger
						render={
							<Button
								variant="ghost"
								size="default"
								disabled
								focusableWhenDisabled
								aria-label={title}
								aria-describedby={`${id}-reason`}
								className="aria-disabled:opacity-50 @max-sm/toolbar:px-1.5"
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
		);
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					disabled={disabled}
					render={
						<Button
							variant="ghost"
							size="default"
							aria-label={title}
							title={title}
							className="@max-sm/toolbar:px-1.5"
						/>
					}
				>
					{face}
				</DropdownMenuTrigger>
				<DropdownMenuContent container={container} align="end" className="w-60">
					<DropdownMenuGroup>
						<DropdownMenuLabel>{t`View`}</DropdownMenuLabel>
						{views.map(item)}
					</DropdownMenuGroup>
					{savedEntries.length > 0 && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuGroup>
								<DropdownMenuLabel>{t`Saved views`}</DropdownMenuLabel>
								{savedEntries.map(item)}
							</DropdownMenuGroup>
						</>
					)}
					{reset !== undefined && (
						<>
							<DropdownMenuSeparator />
							{item(reset)}
						</>
					)}
					<DropdownMenuSeparator />
					<DropdownMenuItem onClick={() => openDialog(undefined)}>
						{t`Save view…`}
					</DropdownMenuItem>
					{(saved.length > 0 || submenuOpen) && (
						<>
							{eachSaved(
								t`Rename view`,
								(name) => t`Rename ${name}`,
								openDialog,
							)}
							{eachSaved(t`Delete view`, (name) => t`Delete ${name}`, onDelete)}
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<SaveViewDialog
				open={dialogOpen}
				naming={naming}
				reserved={Object.values(labels)}
				onOpenChange={setDialogOpen}
				onSave={onSave}
				onRename={onRename}
			/>
		</>
	);
}
