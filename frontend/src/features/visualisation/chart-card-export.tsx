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
	onExport: (format: ExportFormat) => void;
	/** Whether the header shows the trigger as an icon, named by its tooltip. */
	folded?: boolean;
	className?: string;
}

function ChartCardExportItems({
	onExport,
}: Pick<ChartCardExportProps, "onExport">) {
	const { t } = useLingui();
	return (
		<>
			<DropdownMenuItem onClick={() => onExport("png")}>
				{t`Download PNG`}
			</DropdownMenuItem>
			<DropdownMenuItem onClick={() => onExport("svg")}>
				{t`Download SVG`}
			</DropdownMenuItem>
			<DropdownMenuItem onClick={() => onExport("csv")}>
				{t`Download CSV`}
			</DropdownMenuItem>
		</>
	);
}

export function ChartCardExport({
	disabled,
	onExport,
	folded = false,
	className,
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
				<ChartCardExportItems onExport={onExport} />
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Export as a narrow card's menu holds it. */
export function ChartCardExportSubmenu({
	disabled,
	onExport,
}: Pick<ChartCardExportProps, "disabled" | "onExport">) {
	const { t } = useLingui();
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger disabled={disabled}>
				{t`Export`}
			</DropdownMenuSubTrigger>
			<DropdownMenuSubContent>
				<ChartCardExportItems onExport={onExport} />
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}
