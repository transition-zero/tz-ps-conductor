import { useLingui } from "@lingui/react/macro";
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
	onExport: (allColumns: boolean) => void;
}

export function ExportMenu({
	shown,
	total,
	filtered,
	shownColumns,
	allColumns,
	disabled,
	onExport,
}: ExportMenuProps) {
	const { t, i18n } = useLingui();
	const rows = i18n.number(shown);
	const of = i18n.number(total);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				disabled={disabled}
				render={<Button variant="ghost" size="default" />}
			>
				<Download />
				{t`Export`}
				<ChevronDown className="size-3.5 text-muted-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-60">
				<DropdownMenuGroup>
					<DropdownMenuLabel>
						{filtered ? t`Filtered: ${rows} of ${of} rows` : t`All ${of} rows`}
					</DropdownMenuLabel>
					<DropdownMenuItem onClick={() => onExport(false)}>
						{t`CSV (shown columns)`}
						<DropdownMenuShortcut className="tracking-normal tabular-nums">
							{i18n.number(shownColumns)}
						</DropdownMenuShortcut>
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => onExport(true)}>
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
