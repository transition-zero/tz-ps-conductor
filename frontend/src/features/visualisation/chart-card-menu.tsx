import { useLingui } from "@lingui/react/macro";
import type { ChartCardCols } from "@tz-ps-conductor/sdk/generated/model";
import type { ReactNode } from "react";
import {
	CardMenuItem,
	CardMenuRadioGroup,
	CardMenuRadioItem,
	CardMenuSeparator,
	CardMenuSub,
} from "@/features/visualisation/card-menu-parts";
import { CARD_WIDTHS, widthName } from "@/features/visualisation/grid";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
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
	// The card's own actions, first: a narrow card's header moves them here, and its
	// right-click menu always has them.
	moved?: ReactNode;
}

/** The card's ⋯ menu. Its right-click menu draws the same items. */
export function ChartCardMenu(props: ChartCardMenuProps) {
	const { t } = useLingui();
	const { title } = props;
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
				<ChartCardMenuItems {...props} />
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function ChartCardMenuItems({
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
		<>
			{moved}
			<CardMenuSub label={t`Width`}>
				<CardMenuRadioGroup
					value={cols}
					onValueChange={(next) => onWidth(next as ChartCardCols)}
				>
					{CARD_WIDTHS.map((each) => (
						<CardMenuRadioItem
							key={each}
							value={each}
							disabled={each < leastCols}
						>
							{widthName(i18n, each)}
						</CardMenuRadioItem>
					))}
				</CardMenuRadioGroup>
			</CardMenuSub>
			{onTaller && (
				<>
					<CardMenuItem closeOnClick={false} onClick={onTaller}>
						{t`Taller`}
					</CardMenuItem>
					<CardMenuItem
						closeOnClick={false}
						disabled={onShorter === undefined}
						onClick={onShorter}
					>
						{t`Shorter`}
					</CardMenuItem>
				</>
			)}
			{onFit && <CardMenuItem onClick={onFit}>{t`Fit height`}</CardMenuItem>}
			{(onDuplicate || onReset) && <CardMenuSeparator />}
			{onDuplicate && (
				<CardMenuItem onClick={onDuplicate}>{t`Duplicate`}</CardMenuItem>
			)}
			{onReset && (
				<CardMenuItem onClick={onReset}>{t`Reset to preset`}</CardMenuItem>
			)}
			<CardMenuSeparator />
			<CardMenuItem variant="destructive" onClick={onRemove}>
				{t`Remove`}
			</CardMenuItem>
		</>
	);
}
