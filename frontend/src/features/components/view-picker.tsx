import { useLingui } from "@lingui/react/macro";
import { useContext } from "react";
import { PopupContainer } from "@/components/popup-container";
import type { ColumnView } from "@/features/components/column-views";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDown, LayersIcon } from "@/ui/icons";

export type PickedView = ColumnView | "default";

export interface ViewPickerEntry {
	view: ColumnView;
	count: number;
}

export interface ViewPickerProps {
	active: PickedView | "custom";
	views: readonly ViewPickerEntry[];
	defaultCount: number;
	disabled: boolean;
	onPick: (view: PickedView) => void;
}

export function ViewPicker({
	active,
	views,
	defaultCount,
	disabled,
	onPick,
}: ViewPickerProps) {
	const { t, i18n } = useLingui();
	const container = useContext(PopupContainer);
	const labels: Record<PickedView | "custom", string> = {
		essential: t`Essential`,
		modified: t`Modified`,
		default: t`Default columns`,
		custom: t`Custom`,
	};
	const name = labels[active];
	const item = (view: PickedView, count: number) => (
		<DropdownMenuRadioItem key={view} value={view} closeOnClick>
			{labels[view]}
			<DropdownMenuShortcut className="me-5 tracking-normal tabular-nums">
				{i18n.number(count)}
			</DropdownMenuShortcut>
		</DropdownMenuRadioItem>
	);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				disabled={disabled}
				render={
					<Button
						variant="ghost"
						size="default"
						aria-label={t`View: ${name}`}
						title={t`View`}
						className="@max-sm/toolbar:px-1.5"
					/>
				}
			>
				<LayersIcon />
				<span className="text-muted-foreground @max-3xl/toolbar:sr-only">
					{t`View:`}
				</span>
				<span className="max-w-32 truncate">{name}</span>
				<ChevronDown className="size-3.5 text-muted-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent container={container} align="end" className="w-60">
				<DropdownMenuGroup>
					<DropdownMenuLabel>{t`Table view`}</DropdownMenuLabel>
					<DropdownMenuRadioGroup
						value={active}
						onValueChange={(view: PickedView) => onPick(view)}
					>
						{views.map(({ view, count }) => item(view, count))}
						<DropdownMenuSeparator />
						{item("default", defaultCount)}
					</DropdownMenuRadioGroup>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
