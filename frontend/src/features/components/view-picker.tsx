import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useContext, useId } from "react";
import { PopupContainer } from "@/components/popup-container";
import type { ColumnView } from "@/features/components/column-views";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDown, LayersIcon } from "@/ui/icons";

export type PickedView = ColumnView | "default";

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
	disabled: boolean;
	onPick: (view: PickedView) => void;
}

export function ViewPicker({
	matched,
	entries,
	disabled,
	onPick,
}: ViewPickerProps) {
	const { t, i18n } = useLingui();
	const container = useContext(PopupContainer);
	const id = useId();
	const labels: Record<PickedView | "custom", string> = {
		essential: t`Essential`,
		unitCommitment: t`Unit Commitment`,
		modified: t`Modified`,
		results: t`Results`,
		statistics: t`Statistics`,
		default: t`Default columns`,
		custom: t`Custom`,
	};
	const name = matched && labels[matched[0] ?? "custom"];
	const title = name === undefined ? t`View` : t`View: ${name}`;
	const item = ({ view, count, reason }: ViewPickerEntry) => {
		const label = labels[view];
		const described = `${id}-${view}`;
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
					<span className="opacity-50">{label}</span>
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
				{label}
				<DropdownMenuShortcut
					aria-hidden
					className="me-5 tracking-normal tabular-nums"
				>
					{i18n.number(count)}
				</DropdownMenuShortcut>
			</DropdownMenuCheckboxItem>
		);
	};
	const views = entries.filter((each) => each.view !== "default");
	const reset = entries.find((each) => each.view === "default");
	return (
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
				<LayersIcon />
				{name === undefined ? (
					<span className="@max-3xl/toolbar:sr-only">{t`View`}</span>
				) : (
					<>
						<span className="text-muted-foreground @max-3xl/toolbar:sr-only">
							{t({
								message: "View:",
								context: "Followed by the name of the column view in use",
							})}
						</span>
						<span className="max-w-32 truncate @max-sm/toolbar:sr-only">
							{name}
						</span>
					</>
				)}
				<ChevronDown className="size-3.5 text-muted-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent container={container} align="end" className="w-60">
				<DropdownMenuGroup>
					<DropdownMenuLabel>{t`View`}</DropdownMenuLabel>
					{views.map(item)}
					{reset !== undefined && (
						<>
							<DropdownMenuSeparator />
							{item(reset)}
						</>
					)}
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
