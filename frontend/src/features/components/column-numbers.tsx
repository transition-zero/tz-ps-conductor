import { useLingui } from "@lingui/react/macro";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
	ColumnFilterClear,
	ColumnFilterTitle,
} from "@/components/column-filter";
import { NumberRange } from "@/components/number-range";
import { ValueOption } from "@/components/value-checklist";
import type { ColumnChecklistSource } from "@/features/components/column-checklist";
import {
	type ColumnFilter,
	columnFilterOf,
	type FilterColumn,
	filterKeeps,
	kindLabel,
	NUMBER_KINDS,
	ticksOf,
	withTicks,
} from "@/features/components/column-filters";
import {
	filtersNumbers,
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
	(a?.notKind ?? []).join() === (b?.notKind ?? []).join() &&
	a?.keep?.join() === b?.keep?.join() &&
	a?.keepKind?.join() === b?.keepKind?.join();

const kindsOf = ({
	notKind,
	keep,
	keepKind,
}: ColumnFilter = {}): ColumnFilter => ({
	...(notKind !== undefined && { notKind }),
	...(keep !== undefined && { keep }),
	...(keepKind !== undefined && { keepKind }),
});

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
	const held = columnFilterOf(source.filters, colId);
	// `held`, and ahead of it while a handle moves or a change is on its way to the URL.
	const [filter, setFilter] = useState(held);
	const [writes, setWrites] = useState(0);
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
	const keeps = column.unread ? () => true : filterKeeps(filter ?? {});

	const withNumbers = (next: NumberFilter): ColumnFilter | undefined => {
		const all = {
			...kindsOf(filter),
			...next,
		};
		return Object.keys(all).length === 0 ? undefined : all;
	};
	// Any change but a handle's move ends the run of moves. A press on the track blurs a box,
	// which writes what it held mid-move, so the move is dropped too.
	const set = (next: ColumnFilter | undefined, replace = false) => {
		run.current = undefined;
		before.current = undefined;
		setFilter(next);
		setWrites((count) => count + 1);
		written.current = next;
		void source
			.onSet(colId, next, replace)
			.finally(() => setWrites((count) => count - 1));
	};
	const written = useRef(held);
	// Where the handles' run of moves began and is now; the run is one step of Back.
	const run = useRef<{
		from: ColumnFilter | undefined;
		to: ColumnFilter | undefined;
	}>(undefined);
	const before = useRef<{ filter: ColumnFilter | undefined }>(undefined);
	// A handle put back where it was leaves on the quick chip it took off.
	const movedTo = (bounds: NumberFilter) => {
		const start = before.current?.filter;
		return start?.is !== undefined && !filtersNumbers(bounds)
			? start
			: withNumbers(bounds);
	};
	// Counted as a key, so Clear filter also drops text in a box that set no bound.
	const [clears, setClears] = useState(0);
	// Back, or any change made elsewhere, ends the run and drops a move under way. Before
	// paint, so the popover never shows the filter Back removed.
	useLayoutEffect(() => {
		if (writes > 0 || same(held, written.current)) return;
		written.current = held;
		run.current = undefined;
		before.current = undefined;
		setFilter(held);
	}, [held, writes]);

	const ticked = ticksOf(filter);
	const fallback = field && shownDefault(i18n, field);
	// Ticking a kind no row holds would otherwise remove its own box.
	const seen = useRef(new Set<string>());
	for (const { id } of entries) seen.current.add(id);
	const listed = NUMBER_KINDS.flatMap((kind) => {
		const id = `kind:${kind}`;
		const entry = entries.find((each) => each.id === id);
		const always =
			field?.is_output === false &&
			(kind === "set" ||
				(kind === "series" && field.series_support !== "none") ||
				(kind === "default" && fallback !== undefined));
		if (!seen.current.has(id) && !always) return [];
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
									// Read from the boxes, so a kept list becomes the kinds it hides.
									const hidden = listed.flatMap(({ value }) =>
										ticked(value) ? [] : [value],
									);
									const { notKind } =
										withTicks(
											withTicks(undefined, hidden, false),
											[option.value],
											on,
										) ?? {};
									const {
										notKind: _,
										keep: _keep,
										keepKind: _keepKind,
										...rest
									} = filter ?? {};
									const next = { ...rest, ...(notKind && { notKind }) };
									set(Object.keys(next).length === 0 ? undefined : next);
								}}
							/>
						))}
					</div>
				)}
				<div className="flex flex-col gap-3 px-3 py-3">
					<NumberRange
						key={clears}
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
							setFilter(movedTo(bounds));
						}}
						onSettle={(bounds) => {
							const next = movedTo(bounds);
							const start = before.current;
							before.current = undefined;
							if (start === undefined || same(start.filter, next)) return;
							const last = run.current;
							const goesOn = last !== undefined && same(start.filter, last.to);
							const from = goesOn ? last.from : start.filter;
							set(next, goesOn);
							run.current = same(from, next) ? undefined : { from, to: next };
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
					onClick={() => {
						set(undefined);
						setClears((count) => count + 1);
					}}
				/>
			</div>
		</>
	);
}
