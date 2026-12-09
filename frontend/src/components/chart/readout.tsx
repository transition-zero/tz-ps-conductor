import { useLingui } from "@lingui/react/macro";
import { formatValue } from "@/components/chart/format";
import { entryId } from "@/components/chart/store";
import { timeLabel } from "@/components/chart/time";
import type {
	ChartEntry,
	ChartPositions,
	ChartReading,
} from "@/components/chart/types";

const MAX_ROWS = 10;
// The card's sizes in pixels: its padding, border, title and gap; the Total row; each
// line after the rows ("+ N more", "N more at 0"); and each row.
const CARD = 52;
const TOTAL_ROW = 29;
const TRAILING_LINE = 22;
const ROW = 20;

function positionTitle(
	i18n: ReturnType<typeof useLingui>["i18n"],
	positions: ChartPositions,
	hovered: number,
) {
	return positions.kind === "time"
		? timeLabel(i18n, positions.snapshots, hovered)
		: positions.names[hovered];
}

function readoutValue(entry: ChartEntry, hovered: number) {
	return entry.readoutValues
		? (entry.readoutValues[hovered] ?? 0)
		: (entry.values[hovered] ?? 0) + (entry.negative[hovered] ?? 0);
}

/**
 * The compact readout's position and value: the first solid entry's, or a dashed one's
 * where every entry is dashed. A dashed entry is a reference, such as the saved line under
 * an edit: it stands in only where nothing else is drawn, so a gap the edit makes reads as
 * a gap.
 */
export function compactReading(
	i18n: ReturnType<typeof useLingui>["i18n"],
	entries: readonly ChartEntry[],
	positions: ChartPositions,
	hovered: number | null,
): ChartReading | null {
	const title =
		hovered === null ? undefined : positionTitle(i18n, positions, hovered);
	if (hovered === null || title === undefined) return null;
	const solid = entries.some((entry) => !entry.dashed)
		? entries.filter((entry) => !entry.dashed)
		: entries;
	const value = solid
		.map((entry) => readoutValue(entry, hovered))
		.find(Number.isFinite);
	return { title, value };
}

export function ChartReadout({
	entries,
	positions,
	unit,
	total,
	room,
	announce = true,
	zeroRows = false,
	compact = false,
	hovered,
}: {
	/** The position under the pointer or chosen by key, within `positions`. */
	hovered: number | null;
	entries: readonly ChartEntry[];
	positions: ChartPositions;
	unit: string | null;
	total: boolean;
	/** The height in pixels the card must keep within. */
	room?: number;
	announce?: boolean;
	zeroRows?: boolean;
	compact?: boolean;
}) {
	const { t, i18n } = useLingui();
	if (compact) {
		const reading = compactReading(i18n, entries, positions, hovered);
		return (
			<div
				role={announce ? "status" : undefined}
				aria-live={announce ? "polite" : "off"}
			>
				{reading !== null && (
					<div className="flex w-full items-baseline justify-between gap-2 rounded-md border border-border-strong bg-popover px-2 py-1 text-popover-foreground text-xs shadow-float">
						<span className="truncate">{reading.title}</span>
						<span className="font-medium tabular-nums">
							{reading.value === undefined
								? "—"
								: formatValue(i18n, reading.value)}
						</span>
					</div>
				)}
			</div>
		);
	}
	const title =
		hovered === null ? undefined : positionTitle(i18n, positions, hovered);

	const values = entries
		.map((entry) => ({
			entry,
			value: hovered === null ? 0 : readoutValue(entry, hovered),
		}))
		.filter((row) => Number.isFinite(row.value));
	const rows = values
		.filter((row) => zeroRows || row.value !== 0)
		.sort((left, right) => right.value - left.value);
	const atZero = values.length - rows.length;
	const rowsFor = (lines: number) =>
		room === undefined
			? MAX_ROWS
			: Math.floor(
					(room - CARD - (total ? TOTAL_ROW : 0) - lines * TRAILING_LINE) / ROW,
				);
	const lines = (zero: boolean) => {
		const base = zero ? 1 : 0;
		return rows.length > Math.min(MAX_ROWS, rowsFor(base)) ? base + 1 : base;
	};
	// "N more at 0" goes before it would push out the first row, Total or "+ N more".
	const zeroLine = atZero > 0 && rowsFor(lines(true)) >= 1;
	const maxRows = Math.max(1, Math.min(MAX_ROWS, rowsFor(lines(zeroLine))));
	const more = rows.length - maxRows;
	const sum = rows.reduce((sum, row) => sum + row.value, 0);

	return (
		<div
			role={announce ? "status" : undefined}
			aria-live={announce ? "polite" : "off"}
		>
			{title !== undefined && (
				<div className="flex w-full flex-col gap-1.5 rounded-lg border border-border-strong bg-popover p-3 text-popover-foreground text-xs shadow-float">
					<span className="font-medium text-sm">{title}</span>
					<ul className="flex flex-col gap-1">
						{rows.slice(0, maxRows).map(({ entry, value }) => (
							<li key={entryId(entry)} className="flex items-center gap-2">
								<span
									className="size-2 shrink-0 rounded-full"
									style={{
										backgroundColor:
											(hovered === null
												? undefined
												: entry.colours?.[hovered]) ?? entry.colour,
									}}
								/>
								<span className="flex-1 truncate">{entry.label}</span>
								<span className="tabular-nums">{formatValue(i18n, value)}</span>
								{unit && <span className="text-muted-foreground">{unit}</span>}
							</li>
						))}
					</ul>
					{total && (
						<div className="flex items-center gap-2 border-t pt-1.5">
							<span className="size-2 shrink-0" />
							<span className="flex-1">{t`Total`}</span>
							<span className="font-medium tabular-nums">
								{formatValue(i18n, sum)}
							</span>
							{unit && <span className="text-muted-foreground">{unit}</span>}
						</div>
					)}
					{more > 0 && (
						<span className="text-muted-foreground">{t`+ ${i18n.number(more)} more`}</span>
					)}
					{zeroLine && (
						<span className="text-muted-foreground">{t`${i18n.number(atZero)} more at 0`}</span>
					)}
				</div>
			)}
		</div>
	);
}

export function ChartPieReadout({
	entry,
	value,
	share,
	unit,
}: {
	entry: ChartEntry;
	value: number;
	share: number;
	unit: string | null;
}) {
	const { i18n } = useLingui();
	return (
		<div
			role="status"
			aria-live="polite"
			className="flex w-max max-w-full flex-col gap-1.5 rounded-lg border border-border-strong bg-popover p-3 text-popover-foreground text-xs shadow-float"
		>
			<span className="flex items-center gap-2 font-medium text-sm">
				<span
					className="size-2 shrink-0 rounded-full"
					style={{ backgroundColor: entry.colour }}
				/>
				<span className="truncate">{entry.label}</span>
			</span>
			<span className="flex items-center gap-2">
				<span className="tabular-nums">{formatValue(i18n, value)}</span>
				{unit && <span className="text-muted-foreground">{unit}</span>}
				<span className="ms-auto ps-2 text-muted-foreground tabular-nums">
					{i18n.number(share, { style: "percent", maximumFractionDigits: 1 })}
				</span>
			</span>
		</div>
	);
}
