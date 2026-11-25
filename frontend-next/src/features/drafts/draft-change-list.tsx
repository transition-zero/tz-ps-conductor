import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery } from "@tanstack/react-query";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import type { ReactNode } from "react";
import {
	componentTypeQueryOptions,
	unboundedAsGlyph,
} from "@/features/components/utils";
import type { DraftEntry } from "@/features/drafts/draft";
import { useShownValue } from "@/features/drafts/use-shown-value";
import { typeLabel, typeSingularLabel } from "@/features/networks/utils";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/ui/scroll-area";

export interface DraftChangeListRow {
	entry: DraftEntry;
	// Keeps the row mounted where the entry's name changes; the entry's own otherwise.
	id?: string;
	// In place of the entry's own detail, a line each.
	detail?: readonly string[];
	muted?: boolean;
	action?: ReactNode;
}

// A number field's value as the grid shows it, which needs the field's type.
function useFieldValue(
	project: string,
	name: string,
	types: readonly string[],
): (type: string, attribute: string, value: unknown) => string {
	const shown = useShownValue();
	const framework = useQuery(getGetNetworkQueryOptions(project, name)).data
		?.framework;
	const described = useQueries({
		queries: types.map((type) => ({
			...componentTypeQueryOptions(framework ?? "", type),
			enabled: framework !== undefined,
		})),
	});
	return (type, attribute, value) => {
		const field = described[types.indexOf(type)]?.data?.fields.find(
			(each) => each.name === attribute,
		);
		const text = shown(value);
		return field === undefined ? text : unboundedAsGlyph(field, text);
	};
}

function useEntryDetail(
	project: string,
	name: string,
	types: readonly string[],
): (entry: DraftEntry) => string {
	const { t } = useLingui();
	const shown = useFieldValue(project, name, types);
	return (entry) => {
		if (entry.op === "create") return t`Added`;
		if (entry.op === "delete") return t`Removed`;
		const fields = Object.keys(entry.patch);
		const [only] = fields;
		if (fields.length === 1 && only !== undefined) {
			const before = shown(entry.type, only, entry.before[only]);
			const after = shown(entry.type, only, entry.patch[only]);
			return t`${only}: ${before} → ${after}`;
		}
		const listed = fields.slice(0, 3).join(", ");
		return fields.length > 3
			? t`${plural(fields.length, {
					one: `# field: ${listed}…`,
					other: `# fields: ${listed}…`,
				})}`
			: t`${plural(fields.length, {
					one: `# field: ${listed}`,
					other: `# fields: ${listed}`,
				})}`;
	};
}

export interface DraftChangeListSeries {
	type: string;
	component: string;
	attribute: string;
}

export function DraftChangeList({
	project,
	name,
	label,
	rows,
	series,
}: {
	project: string;
	name: string;
	label: string;
	rows: readonly DraftChangeListRow[];
	series?: { label: string; rows: readonly DraftChangeListSeries[] };
}) {
	const types = [...new Set(rows.map(({ entry }) => entry.type))];
	const detailOf = useEntryDetail(project, name, types);
	const withSeries = series !== undefined && series.rows.length > 0;
	return (
		<ScrollArea className="rounded-xl border" viewportClassName="max-h-80">
			{(rows.length > 0 || !withSeries) && (
				<ul aria-label={label} className="divide-y">
					{rows.map(({ entry, id, detail, muted, action }) => (
						<DraftChangeListItem
							key={id ?? `${entry.op}/${entry.type}/${entry.name}`}
							type={entry.type}
							name={entry.name}
							removed={entry.op === "delete"}
							muted={muted}
							action={action}
						>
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
						</DraftChangeListItem>
					))}
				</ul>
			)}
			{withSeries && (
				<ul
					aria-label={series.label}
					className={cn("divide-y", rows.length > 0 && "border-t")}
				>
					{series.rows.map((each) => (
						<DraftChangeListItem
							key={JSON.stringify([each.type, each.attribute, each.component])}
							type={each.type}
							name={each.component}
						>
							<span className="block truncate text-xs text-muted-foreground tabular-nums">
								{each.attribute}
							</span>
						</DraftChangeListItem>
					))}
				</ul>
			)}
		</ScrollArea>
	);
}

function DraftChangeListItem({
	type,
	name,
	removed = false,
	muted = false,
	action,
	children,
}: {
	type: string;
	name: string;
	removed?: boolean;
	muted?: boolean;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<li
			className={cn("flex items-center gap-3 px-3 py-2", muted && "opacity-60")}
		>
			<span className="w-23 shrink-0 truncate text-xs text-muted-foreground">
				{typeSingularLabel(type) ?? typeLabel(type)}
			</span>
			<span className="min-w-0 flex-1">
				<span
					className={cn(
						"block truncate text-sm text-foreground",
						removed && "line-through",
					)}
				>
					{name}
				</span>
				{children}
			</span>
			{action}
		</li>
	);
}
