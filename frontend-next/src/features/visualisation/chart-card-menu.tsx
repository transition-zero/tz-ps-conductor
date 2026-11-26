import { useLingui } from "@lingui/react/macro";
import type { ChartSettings } from "@/features/visualisation/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { EllipsisIcon } from "@/ui/icons";

export interface ChartCardMenuProps {
	title: string;
	width: ChartSettings["width"];
	onWidth: (width: ChartSettings["width"]) => void;
	// Absent on the first card.
	onMoveUp?: () => void;
	// Absent on the last card.
	onMoveDown?: () => void;
	onDuplicate: () => void;
	// Present only on a default chart whose options changed.
	onReset?: () => void;
	onRemove: () => void;
}

export function ChartCardMenu({
	title,
	width,
	onWidth,
	onMoveUp,
	onMoveDown,
	onDuplicate,
	onReset,
	onRemove,
}: ChartCardMenuProps) {
	const { t } = useLingui();
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`${title} actions`}
					/>
				}
			>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-50">
				<DropdownMenuItem
					onClick={() => onWidth(width === "full" ? "half" : "full")}
				>
					{width === "full" ? t`Half width` : t`Full width`}
				</DropdownMenuItem>
				<DropdownMenuItem disabled={onMoveUp === undefined} onClick={onMoveUp}>
					{t`Move up`}
				</DropdownMenuItem>
				<DropdownMenuItem
					disabled={onMoveDown === undefined}
					onClick={onMoveDown}
				>
					{t`Move down`}
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem
					onClick={onDuplicate}
				>{t`Duplicate`}</DropdownMenuItem>
				{onReset && (
					<DropdownMenuItem
						onClick={onReset}
					>{t`Reset to preset`}</DropdownMenuItem>
				)}
				<DropdownMenuSeparator />
				<DropdownMenuItem variant="destructive" onClick={onRemove}>
					{t`Remove`}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
