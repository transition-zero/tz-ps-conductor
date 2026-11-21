import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { DraftEntry } from "@/features/drafts/draft";
import { useShownValue } from "@/features/drafts/use-shown-value";
import { typeLabel } from "@/features/networks/utils";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/ui/scroll-area";

export interface DraftChangeListRow {
	entry: DraftEntry;
	// In place of the entry's own detail, a line each.
	detail?: readonly string[];
	muted?: boolean;
	action?: ReactNode;
}

function useEntryDetail(): (entry: DraftEntry) => string {
	const { t, i18n } = useLingui();
	const shown = useShownValue();
	return (entry) => {
		if (entry.op === "create") return t`Added`;
		if (entry.op === "delete") return t`Removed`;
		const fields = Object.keys(entry.patch);
		const [only] = fields;
		if (fields.length === 1 && only !== undefined) {
			const before = shown(entry.before[only]);
			const after = shown(entry.patch[only]);
			return t`${only}: ${before} → ${after}`;
		}
		const count = i18n.number(fields.length);
		const listed = fields.slice(0, 3).join(", ");
		return fields.length > 3
			? t`${count} fields: ${listed}…`
			: t`${count} fields: ${listed}`;
	};
}

export function DraftChangeList({
	label,
	rows,
}: {
	label: string;
	rows: readonly DraftChangeListRow[];
}) {
	const detailOf = useEntryDetail();
	return (
		<ScrollArea className="max-h-80 min-h-0 rounded-xl border">
			<ul aria-label={label} className="divide-y">
				{rows.map(({ entry, detail, muted, action }) => (
					<li
						key={`${entry.op}/${entry.type}/${entry.name}`}
						className={cn(
							"flex items-center gap-3 px-3 py-2",
							muted && "opacity-60",
						)}
					>
						<span className="w-23 shrink-0 truncate text-xs text-muted-foreground">
							{typeLabel(entry.type)}
						</span>
						<span className="min-w-0 flex-1">
							<span
								className={cn(
									"block truncate text-sm text-foreground",
									entry.op === "delete" && "line-through",
								)}
							>
								{entry.name}
							</span>
							{detail === undefined ? (
								<span className="block truncate text-xs text-muted-foreground tabular-nums">
									{detailOf(entry)}
								</span>
							) : (
								detail.map((line) => (
									<span
										key={line}
										className="block text-xs text-muted-foreground tabular-nums break-words"
									>
										{line}
									</span>
								))
							)}
						</span>
						{action}
					</li>
				))}
			</ul>
		</ScrollArea>
	);
}
