import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useContext } from "react";
import { PopupContainer } from "@/components/popup-container";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDown, Download } from "@/ui/icons";

export interface ExportMenuProps {
	shown: number;
	total: number;
	filtered: boolean;
	shownColumns: number;
	allColumns: number;
	disabled: boolean;
	// Waits on reads only the all-columns export writes.
	allColumnsDisabled: boolean;
	onExport: (allColumns: boolean) => void;
}

export function ExportMenu({
	shown,
	total,
	filtered,
	shownColumns,
	allColumns,
	disabled,
	allColumnsDisabled,
	onExport,
}: ExportMenuProps) {
	const { t, i18n } = useLingui();
	const container = useContext(PopupContainer);
	const rows = i18n.number(shown);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				disabled={disabled}
				render={
					<Button
						variant="ghost"
						size="default"
						title={t`Export`}
						className="@max-sm/toolbar:px-1.5"
					/>
				}
			>
				<Download />
				<span className="@max-3xl/toolbar:sr-only">{t`Export`}</span>
				<ChevronDown className="size-3.5 text-muted-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent container={container} align="end" className="w-60">
				<DropdownMenuGroup>
					<DropdownMenuLabel className="px-2 pt-2 pb-1 font-medium leading-tight text-muted-foreground">
						{filtered
							? plural(total, {
									one: `Filtered: ${rows} of # row`,
									other: `Filtered: ${rows} of # rows`,
								})
							: plural(total, { one: "All # row", other: "All # rows" })}
					</DropdownMenuLabel>
					<DropdownMenuItem disabled={disabled} onClick={() => onExport(false)}>
						{t`CSV (shown columns)`}
						<DropdownMenuShortcut className="tracking-normal tabular-nums">
							{i18n.number(shownColumns)}
						</DropdownMenuShortcut>
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={disabled || allColumnsDisabled}
						onClick={() => onExport(true)}
					>
						{t`CSV (all columns)`}
						<DropdownMenuShortcut className="tracking-normal tabular-nums">
							{i18n.number(allColumns)}
						</DropdownMenuShortcut>
					</DropdownMenuItem>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
