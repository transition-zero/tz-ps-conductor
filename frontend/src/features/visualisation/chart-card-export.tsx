import { useLingui } from "@lingui/react/macro";
import {
	CardMenuItem,
	CardMenuSub,
} from "@/features/visualisation/card-menu-parts";
import {
	HEADER_LABEL,
	HEADER_TOGGLE,
} from "@/features/visualisation/constants";
import type { ExportFormat } from "@/features/visualisation/use-chart-export";
import { cn } from "@/lib/utils";
import {
	DropdownMenu,
	DropdownMenuContent,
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
}

function ChartCardExportItems({
	noImage,
	onExport,
}: Pick<ChartCardExportProps, "noImage" | "onExport">) {
	const { t } = useLingui();
	return (
		<>
			<CardMenuItem disabled={noImage} onClick={() => onExport("png")}>
				{t`Download PNG`}
			</CardMenuItem>
			<CardMenuItem disabled={noImage} onClick={() => onExport("svg")}>
				{t`Download SVG`}
			</CardMenuItem>
			<CardMenuItem onClick={() => onExport("csv")}>
				{t`Download CSV`}
			</CardMenuItem>
		</>
	);
}

export function ChartCardExport({
	disabled,
	noImage,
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
				<ChartCardExportItems noImage={noImage} onExport={onExport} />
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
		<CardMenuSub label={t`Export`} disabled={disabled}>
			<ChartCardExportItems noImage={noImage} onExport={onExport} />
		</CardMenuSub>
	);
}
