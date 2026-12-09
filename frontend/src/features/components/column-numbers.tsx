import { useLingui } from "@lingui/react/macro";
import { useMemo, useRef, useState } from "react";
import {
	ColumnFilterClear,
	ColumnFilterTitle,
} from "@/components/column-filter";
import { NumberRange } from "@/components/number-range";
import { ValueOption } from "@/components/value-checklist";
import type { ColumnChecklistSource } from "@/features/components/column-checklist";
import {
	type ColumnFilter,
	type FilterColumn,
	filterKeeps,
	filterOf,
	kindLabel,
	NUMBER_KINDS,
	ticksOf,
	withTicks,
} from "@/features/components/column-filters";
import {
	type NumberFilter,
	QUICK_FILTERS,
	quickLabel,
} from "@/features/components/number-filters";
import { shownDefault } from "@/features/components/utils";
import { shownNumber } from "@/lib/format-number";
import { ScrollArea } from "@/ui/scroll-area";
import { Toggle } from "@/ui/toggle";

const same = (a: ColumnFilter | undefined, b: ColumnFilter | undefined) =>
	a?.min === b?.min &&
	a?.max === b?.max &&
	a?.is === b?.is &&
	(a?.notKind ?? []).join() === (b?.notKind ?? []).join();

const kindsOf = (filter: ColumnFilter | undefined): ColumnFilter =>
	filter?.notKind === undefined ? {} : { notKind: filter.notKind };

/** A number column's filter: its kinds of cell, where it has several, over a range. */
export function ColumnNumbers({
	source,
	colId,
	column,
	numbers: { unit, kinds },
}: {
	source: ColumnChecklistSource;
	colId: string;
	column: FilterColumn;
	numbers: NonNullable<FilterColumn["numbers"]>;
}) {
	const { t, i18n } = useLingui();
	const { label, field } = column;
	const held = filterOf(source.filters, colId);
	// A handle's move, or a change on its way to the URL, until `over` is replaced there.
	const [ahead, setAhead] = useState<{
		filter: ColumnFilter | undefined;
		over: ColumnFilter | undefined;
	}>();
	const filter =
		ahead !== undefined && ahead.over === held ? ahead.filter : held;
	// Not read again as a handle moves, which renders this alone.
	const cells = useMemo(() => source.cellsOf(colId), [source, colId]);
	const entries = useMemo(
		() => (kinds ? source.entriesOf(colId) : []),
		[source, colId, kinds],
	);
	const drawn = useMemo(
		() =>
			cells.flatMap((cell) =>
				cell.kind !== "value" &&
				cell.number !== undefined &&
				Number.isFinite(cell.number)
					? [{ cell, number: cell.number }]
					: [],
			),
		[cells],
	);
	const numbers = useMemo(() => drawn.map(({ number }) => number), [drawn]);
	const keeps = column.pending ? () => true : filterKeeps(filter ?? {});

	const withNumbers = (next: NumberFilter): ColumnFilter | undefined => {
		const all = {
			...kindsOf(filter),
			...next,
		};
		return Object.keys(all).length === 0 ? undefined : all;
	};
	const set = (next: ColumnFilter | undefined, replace = false) => {
		setAhead({ filter: next, over: held });
		source.onSet(colId, next, replace);
	};
	// What the handles' last move left, so the next one is the same step of Back.
	const settled = useRef<{ filter: ColumnFilter | undefined }>(undefined);
	const before = useRef<{ filter: ColumnFilter | undefined }>(undefined);

	const ticked = ticksOf(filter);
	const fallback = field && shownDefault(i18n, field);
	const listed = NUMBER_KINDS.flatMap((kind) => {
		const id = `kind:${kind}`;
		const entry = entries.find((each) => each.id === id);
		const always =
			field?.is_output === false &&
			(kind === "set" ||
				(kind === "series" && field.series_support !== "none") ||
				(kind === "default" && fallback !== undefined));
		if (entry === undefined && !always) return [];
		return [
			{
				value: id,
				label:
					kind === "set"
						? t`Set (one number)`
						: kind === "default" && fallback !== undefined
							? t`Default (${fallback})`
							: kindLabel(kind),
				count: entry?.count ?? 0,
				special: kind === "default" || kind === "empty",
			},
		];
	});
	return (
		<>
			<ColumnFilterTitle
				label={label}
				unit={unit}
				shown={cells.filter(keeps).length}
				total={source.total}
			/>
			<ScrollArea className="flex min-h-0 flex-col">
				{kinds && (
					<div className="mt-2 flex flex-col border-b pb-1">
						{listed.map((option) => (
							<ValueOption
								key={option.value}
								option={option}
								ticked={ticked(option.value)}
								onTick={(on) => {
									const { notKind } =
										withTicks(kindsOf(filter), [option.value], on) ?? {};
									const { notKind: _, ...rest } = filter ?? {};
									const next = { ...rest, ...(notKind && { notKind }) };
									set(Object.keys(next).length === 0 ? undefined : next);
								}}
							/>
						))}
					</div>
				)}
				<div className="flex flex-col gap-3 px-3 py-3">
					<NumberRange
						numbers={numbers}
						kept={(index) => {
							const at = drawn[index];
							return at !== undefined && keeps(at.cell);
						}}
						unit={unit}
						format={(value) => shownNumber(i18n, value)}
						bounds={filter ?? {}}
						onMove={(bounds) => {
							before.current ??= { filter };
							setAhead({ filter: withNumbers(bounds), over: held });
						}}
						onSettle={(bounds) => {
							const next = withNumbers(bounds);
							const start = before.current;
							before.current = undefined;
							if (same(start?.filter, next)) return;
							set(
								next,
								settled.current !== undefined &&
									same(start?.filter, settled.current.filter),
							);
							settled.current = { filter: next };
						}}
						onType={(bounds) => set(withNumbers(bounds))}
					/>
					<div className="flex flex-wrap gap-1">
						{QUICK_FILTERS.map((quick) => (
							<Toggle
								key={quick}
								size="xs"
								pressed={filter?.is === quick}
								onPressedChange={(on) =>
									set(withNumbers(on ? { is: quick } : {}))
								}
								className="rounded-full border border-border-strong px-2 font-normal text-xs text-foreground hover:bg-accent data-pressed:border-brand/40 data-pressed:bg-brand/10 data-pressed:shadow-none"
							>
								{quickLabel(quick)}
							</Toggle>
						))}
					</div>
				</div>
			</ScrollArea>
			<div className="flex justify-end border-t p-1.5">
				<ColumnFilterClear
					disabled={filter === undefined}
					onClick={() => set(undefined)}
				/>
			</div>
		</>
	);
}
