import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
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
	onMoveUp?: () => void;
	onMoveDown?: () => void;
	onDuplicate: () => void;
	onReset?: () => void;
	onRemove: () => void;
	// The header's actions a narrow card moves to the top of its menu.
	moved?: ReactNode;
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
	moved,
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
						data-chart-menu
					/>
				}
			>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-50">
				{moved}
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
