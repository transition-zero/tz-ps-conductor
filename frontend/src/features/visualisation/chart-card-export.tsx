import { useLingui } from "@lingui/react/macro";
import {
	HEADER_LABEL,
	HEADER_TOGGLE,
} from "@/features/visualisation/constants";
import type { ExportFormat } from "@/features/visualisation/use-chart-export";
import { cn } from "@/lib/utils";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { Download } from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export interface ChartCardExportProps {
	disabled: boolean;
	noImage: boolean;
	onExport: (format: ExportFormat) => void;
	/** Whether the header shows the trigger as an icon, named by its tooltip. */
	folded?: boolean;
	className?: string;
	/** A card with no image to draw, such as a table, offers CSV alone. */
	csvOnly?: boolean;
}

function ChartCardExportItems({
	noImage,
	onExport,
	csvOnly = false,
}: Pick<ChartCardExportProps, "noImage" | "onExport" | "csvOnly">) {
	const { t } = useLingui();
	return (
		<>
			{!csvOnly && (
				<>
					<DropdownMenuItem disabled={noImage} onClick={() => onExport("png")}>
						{t`Download PNG`}
					</DropdownMenuItem>
					<DropdownMenuItem disabled={noImage} onClick={() => onExport("svg")}>
						{t`Download SVG`}
					</DropdownMenuItem>
				</>
			)}
			<DropdownMenuItem onClick={() => onExport("csv")}>
				{t`Download CSV`}
			</DropdownMenuItem>
		</>
	);
}

export function ChartCardExport({
	disabled,
	noImage,
	onExport,
	folded = false,
	className,
	csvOnly,
}: ChartCardExportProps) {
	const { t } = useLingui();
	return (
		<DropdownMenu>
			<Tooltip disabled={!folded}>
				<TooltipTrigger
					render={
						<DropdownMenuTrigger
							className={cn(HEADER_TOGGLE, className)}
							disabled={disabled}
						/>
					}
				>
					<Download />
					<span className={HEADER_LABEL}>{t`Export`}</span>
				</TooltipTrigger>
				<TooltipContent>{t`Export`}</TooltipContent>
			</Tooltip>
			<DropdownMenuContent align="end">
				<ChartCardExportItems
					noImage={noImage}
					onExport={onExport}
					csvOnly={csvOnly}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function ChartCardExportSubmenu({
	disabled,
	noImage,
	onExport,
}: Pick<ChartCardExportProps, "disabled" | "noImage" | "onExport">) {
	const { t } = useLingui();
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger disabled={disabled}>
				{t`Export`}
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent>
				<ChartCardExportItems noImage={noImage} onExport={onExport} />
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}
