import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Button } from "@/ui/button";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/empty";
import { ListFilterIcon } from "@/ui/icons";

// More would outgrow the space a short table keeps for the message.
const NAMED = 3;

export function NoMatchingRows({
	lower,
	columns,
	others,
	total,
	compact = false,
	onClear,
}: {
	lower: string;
	columns: readonly string[];
	// What else narrows the rows, such as the search.
	others: readonly string[];
	total: number;
	// Drops the icon, for a table too short to hold it above the button.
	compact?: boolean;
	onClear: () => void;
}) {
	const { t, i18n } = useLingui();
	const list = (items: readonly string[]) => {
		const last = items.at(-1);
		if (items.length < 2) return last ?? "";
		const rest = items.slice(0, -1).join(", ");
		return t`${rest} and ${last}`;
	};
	const more = i18n.number(columns.length - NAMED);
	const named = list(
		columns.length > NAMED
			? [...columns.slice(0, NAMED), t`${more} more`]
			: columns,
	);
	const filters = plural(columns.length, {
		one: `the filter on ${named}`,
		other: `the filters on ${named}`,
	});
	const all = list(columns.length === 0 ? others : [...others, filters]);
	// The grid filters a moment after the search is cleared.
	if (all === "") return null;
	return (
		<Empty className="pointer-events-auto gap-3 p-4 whitespace-normal">
			<EmptyHeader className="gap-1">
				{!compact && (
					<EmptyMedia
						variant="icon"
						className="size-9 rounded-full bg-foreground/6"
					>
						<ListFilterIcon />
					</EmptyMedia>
				)}
				<EmptyTitle className="font-semibold">
					{t`No ${lower} match these filters`}
				</EmptyTitle>
				<EmptyDescription className="wrap-anywhere">
					{others.length > 0
						? plural(total, {
								one: `The only row does not match ${all}.`,
								other: `None of the # rows match ${all}.`,
							})
						: columns.length === 1
							? plural(total, {
									one: `The filter on ${named} hides the only row.`,
									other: `The filter on ${named} leaves none of the # rows.`,
								})
							: plural(total, {
									one: `The filters on ${named} hide the only row.`,
									other: `The filters on ${named} leave none of the # rows.`,
								})}
				</EmptyDescription>
			</EmptyHeader>
			<Button variant="outline" size="sm" onClick={onClear}>
				{t`Clear filters`}
			</Button>
		</Empty>
	);
}
