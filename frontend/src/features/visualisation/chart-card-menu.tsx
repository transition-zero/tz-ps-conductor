import { useLingui } from "@lingui/react/macro";
import type { ChartCardCols } from "@tz-ps-conductor/sdk/generated/model";
import type { ReactNode } from "react";
import { CARD_WIDTHS, widthName } from "@/features/visualisation/grid";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { EllipsisIcon } from "@/ui/icons";

export interface ChartCardMenuProps {
	title: string;
	cols: ChartCardCols;
	/** The narrowest width offered, in twelfths. */
	leastCols?: ChartCardCols;
	onWidth: (cols: ChartCardCols) => void;
	/** Left out, with Shorter, on a card as tall as its content. */
	onTaller?: () => void;
	/** Left out on a card at its smallest height. */
	onShorter?: () => void;
	onFit?: () => void;
	onDuplicate?: () => void;
	onReset?: () => void;
	onRemove: () => void;
	// The header's actions a narrow card moves to the top of its menu.
	moved?: ReactNode;
}

export function ChartCardMenu({
	title,
	cols,
	leastCols = 3,
	onWidth,
	onTaller,
	onShorter,
	onFit,
	onDuplicate,
	onReset,
	onRemove,
	moved,
}: ChartCardMenuProps) {
	const { t, i18n } = useLingui();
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
				<DropdownMenuSub>
					<DropdownMenuSubTrigger>{t`Width`}</DropdownMenuSubTrigger>
					<DropdownMenuSubContent>
						<DropdownMenuRadioGroup
							value={cols}
							onValueChange={(next) => onWidth(next as ChartCardCols)}
						>
							{CARD_WIDTHS.map((each) => (
								<DropdownMenuRadioItem
									key={each}
									value={each}
									disabled={each < leastCols}
								>
									{widthName(i18n, each)}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuSubContent>
				</DropdownMenuSub>
				{onTaller && (
					<>
						<DropdownMenuItem closeOnClick={false} onClick={onTaller}>
							{t`Taller`}
						</DropdownMenuItem>
						<DropdownMenuItem
							closeOnClick={false}
							disabled={onShorter === undefined}
							onClick={onShorter}
						>
							{t`Shorter`}
						</DropdownMenuItem>
					</>
				)}
				{onFit && (
					<DropdownMenuItem onClick={onFit}>{t`Fit height`}</DropdownMenuItem>
				)}
				{(onDuplicate || onReset) && <DropdownMenuSeparator />}
				{onDuplicate && (
					<DropdownMenuItem onClick={onDuplicate}>
						{t`Duplicate`}
					</DropdownMenuItem>
				)}
				{onReset && (
					<DropdownMenuItem onClick={onReset}>
						{t`Reset to preset`}
					</DropdownMenuItem>
				)}
				<DropdownMenuSeparator />
				<DropdownMenuItem variant="destructive" onClick={onRemove}>
					{t`Remove`}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
