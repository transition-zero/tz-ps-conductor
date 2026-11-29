import { useLingui } from "@lingui/react/macro";
import type { SkippedCells } from "@/features/components/utils";
import { ScrollArea } from "@/ui/scroll-area";

const LISTED = 8;

// A write that wrote nothing lists every cell, in a scrollable list; one that wrote
// some lists the first eight.
export function SkippedList({
	skipped,
	limited = false,
}: {
	skipped: readonly SkippedCells[];
	limited?: boolean;
}) {
	const { t, i18n } = useLingui();
	const listed = limited ? skipped.slice(0, LISTED) : skipped;
	const more = i18n.number(skipped.length - listed.length);
	return (
		<ScrollArea viewportClassName="max-h-48">
			<ul aria-label={t`Not written`} className="flex flex-col gap-0.5">
				{listed.map(({ key, name, reason }) => (
					<li key={`${key}/${reason}`} className="flex gap-1.5">
						<span
							className="min-w-0 truncate font-medium text-foreground"
							title={name}
						>
							{name}
						</span>
						<span>{reason}</span>
					</li>
				))}
				{listed.length < skipped.length && <li>{t`and ${more} more`}</li>}
			</ul>
		</ScrollArea>
	);
}
