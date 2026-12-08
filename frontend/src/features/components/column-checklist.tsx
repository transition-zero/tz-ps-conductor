import { useQuery } from "@tanstack/react-query";
import { createContext, use } from "react";
import {
	ColumnFilterButton,
	ColumnFilterChecklist,
} from "@/components/column-filter";
import { namesCarrier } from "@/features/component-panel/panel-fields";
import {
	type ColumnFilters,
	type FilterColumn,
	type FilterEntry,
	filterOf,
	ticksOf,
} from "@/features/components/column-filters";
import {
	carrierColours,
	referenceRowsQueryOptions,
} from "@/features/components/utils";
import { useDraft } from "@/features/drafts/use-draft";
import { cssColour } from "@/features/networks/utils";

export interface ColumnChecklistSource {
	project: string;
	name: string;
	// The rows' version, and whether it is an earlier one, which shows no draft.
	version: string | undefined;
	earlier: boolean;
	columns: ReadonlyMap<string, FilterColumn>;
	filters: ColumnFilters;
	entriesOf: (colId: string) => FilterEntry[];
	shown: number;
	total: number;
	onTick: (colId: string, ids: readonly string[], on: boolean) => void;
	onClear: (colId: string) => void;
}

// Read by each header rather than by the columns, which the grid would otherwise build
// again on every tick, closing the checklist.
export const ColumnChecklistContext = createContext<
	ColumnChecklistSource | undefined
>(undefined);

export function ColumnChecklist({ colId }: { colId: string }) {
	const source = use(ColumnChecklistContext);
	const column = source?.columns.get(colId);
	if (source === undefined || column === undefined) return null;
	return (
		<ColumnFilterButton
			label={column.label}
			filtered={filterOf(source.filters, colId) !== undefined}
		>
			<Checklist source={source} colId={colId} column={column} />
		</ColumnFilterButton>
	);
}

// Mounted only while its popover is open, so a closed one reads and counts nothing.
function Checklist({
	source,
	colId,
	column: { label, field },
}: {
	source: ColumnChecklistSource;
	colId: string;
	column: FilterColumn;
}) {
	const { project, name, version, filters } = source;
	const ofCarriers = field !== undefined && namesCarrier(field);
	const draft = useDraft(project, name, !source.earlier);
	const carriers = useQuery({
		...referenceRowsQueryOptions(project, name, "carriers", version),
		enabled: ofCarriers && version !== undefined,
	});
	const colours = ofCarriers
		? carrierColours(draft, carriers.data?.items ?? [])
		: undefined;
	const swatchOf = (value: string) => {
		const colour =
			field?.name === "color" ? value : (colours?.get(value) ?? undefined);
		return colour === undefined ? undefined : cssColour(colour);
	};
	const filter = filterOf(filters, colId);
	return (
		<ColumnFilterChecklist
			label={label}
			options={source.entriesOf(colId).map((entry) => ({
				value: entry.id,
				label: entry.label,
				count: entry.count,
				swatch:
					entry.cell.kind === "value" ? swatchOf(entry.cell.value) : undefined,
				special: entry.cell.kind !== "value",
			}))}
			shown={source.shown}
			total={source.total}
			ticked={ticksOf(filter)}
			filtered={filter !== undefined}
			onTick={(ids, on) => source.onTick(colId, ids, on)}
			onClear={() => source.onClear(colId)}
		/>
	);
}
