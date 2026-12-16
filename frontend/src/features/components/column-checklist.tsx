import { useQuery } from "@tanstack/react-query";
import { createContext, use, useRef } from "react";
import {
	ColumnFilterButton,
	ColumnFilterChecklist,
} from "@/components/column-filter";
import { namesCarrier } from "@/features/component-panel/panel-fields";
import {
	type ColumnFilter,
	type ColumnFilters,
	columnFilterOf,
	type FilterCell,
	type FilterColumn,
	type FilterEntry,
	inReadingOrder,
	kindName,
	ticksOf,
} from "@/features/components/column-filters";
import { ColumnNumbers } from "@/features/components/column-numbers";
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
	// The cells of the rows every other filter leaves.
	cellsOf: (colId: string) => FilterCell[];
	shown: number;
	total: number;
	onTick: (
		colId: string,
		ids: readonly string[],
		on: boolean,
		listed: readonly string[],
	) => void;
	// Hides every entry in `listed` but `ids`, in one step.
	onOnly: (
		colId: string,
		ids: readonly string[],
		listed: readonly string[],
	) => void;
	onClear: (colId: string) => void;
	// Undefined removes the filter; `replace` adds no step of Back. Settles once the page
	// shows the URL it wrote.
	onSet: (
		colId: string,
		filter: ColumnFilter | undefined,
		replace: boolean,
	) => Promise<void>;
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
			filtered={columnFilterOf(source.filters, colId) !== undefined}
		>
			{column.numbers === undefined ? (
				<Checklist source={source} colId={colId} column={column} />
			) : (
				<ColumnNumbers
					source={source}
					colId={colId}
					column={column}
					numbers={column.numbers}
				/>
			)}
		</ColumnFilterButton>
	);
}

// Mounted only while its popover is open, so a closed one reads and counts nothing.
function Checklist({
	source,
	colId,
	column,
}: {
	source: ColumnChecklistSource;
	colId: string;
	column: FilterColumn;
}) {
	const { label, field } = column;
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
	const filter = columnFilterOf(filters, colId);
	const held = new Map(source.entriesOf(colId).map((each) => [each.id, each]));
	// Every entry since the checklist opened, as ticking a value no row holds would otherwise
	// remove its own box. Sorted again only for a new entry: a column of 20,000 values takes
	// about 50 ms.
	const listed = useRef<ReadonlyMap<string, FilterEntry>>(new Map());
	if ([...held.keys()].some((id) => !listed.current.has(id)))
		listed.current = new Map(
			inReadingOrder(column, [
				...new Map([...listed.current, ...held]).values(),
			]).map((each) => [each.id, each]),
		);
	return (
		<ColumnFilterChecklist
			label={label}
			options={[...listed.current.values()].map(({ id, cell, label }) => {
				const count = held.get(id)?.count ?? 0;
				return {
					value: id,
					label,
					count,
					...(cell.kind === "value"
						? { swatch: swatchOf(cell.value) }
						: { name: kindName(cell.kind, count), special: true }),
				};
			})}
			shown={source.shown}
			total={source.total}
			ticked={ticksOf(filter)}
			filtered={filter !== undefined}
			onTick={(ids, on) =>
				source.onTick(colId, ids, on, [...listed.current.keys()])
			}
			onOnly={(ids) => source.onOnly(colId, ids, [...listed.current.keys()])}
			onClear={() => source.onClear(colId)}
		/>
	);
}
