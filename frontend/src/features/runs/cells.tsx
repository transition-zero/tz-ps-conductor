import { cn } from "cn";
import Papa from "papaparse";
import type { ReactNode } from "react";
import { formatNumber } from "#/lib/format-number";
import { guardFormula } from "#/lib/formula-guard";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";

const SPECIAL: Record<string, string> = {
	Infinity: "∞",
	"-Infinity": "−∞",
	NaN: "NaN",
};

export function formatCell(
	cell: ExtendedFloat | null | undefined,
	divisor = 1,
): string {
	if (cell === null || cell === undefined) {
		return "—";
	}
	return typeof cell === "number"
		? formatNumber(cell / divisor)
		: (SPECIAL[cell] ?? cell);
}

export interface Scale {
	unit: string;
	divisor: number;
}

const PREFIXES = ["", "k", "M", "G", "T"];
const POWER_OR_ENERGY = /^([kMGT]?)(Wh|W)$/;

function prefixedUnit(unit: string) {
	if (unit === "currency") {
		return {
			from: 0,
			write: (index: number) =>
				index === 0 ? unit : `${PREFIXES[index]} ${unit}`,
		};
	}
	const named = POWER_OR_ENERGY.exec(unit);
	if (named === null) {
		return undefined;
	}
	const [, prefix = "", base] = named;
	return {
		from: PREFIXES.indexOf(prefix),
		write: (index: number) => `${PREFIXES[index]}${base}`,
	};
}

// Only a unit whose scaled name is known scales. Any other, such as a Calliope word
// unit, a price or a free-text label, is shown as it is.
export function scaleFor(
	unit: string,
	cells: Iterable<ExtendedFloat | null>,
): Scale {
	const prefixed = prefixedUnit(unit);
	if (prefixed === undefined) {
		return { unit, divisor: 1 };
	}
	let largest = 0;
	for (const cell of cells) {
		if (typeof cell === "number" && Number.isFinite(cell)) {
			largest = Math.max(largest, Math.abs(cell));
		}
	}
	const steps =
		largest < 1000
			? 0
			: Math.min(
					PREFIXES.length - 1 - prefixed.from,
					Math.floor(Math.log10(largest) / 3),
				);
	return {
		unit: prefixed.write(prefixed.from + steps),
		divisor: 1000 ** steps,
	};
}

export function writeCsv(
	fields: readonly string[],
	rows: readonly (readonly (string | ExtendedFloat | null)[])[],
): string {
	return Papa.unparse({
		fields: fields.map(guardFormula),
		data: rows.map((row) =>
			row.map((cell) =>
				cell === null
					? ""
					: typeof cell === "number" || cell === "-Infinity"
						? String(cell)
						: guardFormula(cell),
			),
		),
	});
}

export interface CellsColumn {
	key: string;
	header: ReactNode;
}

export interface CellsRow {
	key: string;
	head: ReactNode;
	cells: readonly ReactNode[];
}

export function CellsTable({
	label,
	corner,
	columns,
	rows,
	compact = false,
}: {
	label: string;
	corner: string;
	columns: readonly CellsColumn[];
	rows: readonly CellsRow[];
	compact?: boolean;
}) {
	const cell = compact ? "pe-3" : "px-3 py-1.5";
	return (
		<div
			className={cn(
				"overflow-auto",
				!compact && "max-h-96 rounded-xl bg-card ring-1 ring-foreground/10",
			)}
		>
			<table
				aria-label={label}
				className={cn(
					"whitespace-nowrap",
					compact ? "text-xs" : "w-full text-sm",
				)}
			>
				<thead
					className={cn(
						!compact && "sticky top-0 bg-card text-muted-foreground text-xs",
					)}
				>
					<tr>
						<th
							className={cn(
								cell,
								"text-start",
								compact
									? "font-medium"
									: "py-2 font-normal uppercase tracking-wide",
							)}
						>
							{corner}
						</th>
						{columns.map((column) => (
							<th
								key={column.key}
								className={cn(
									cell,
									"text-end",
									compact ? "font-medium" : "py-2 font-normal",
								)}
							>
								{column.header}
							</th>
						))}
					</tr>
				</thead>
				<tbody className={cn("tabular-nums", compact && "font-mono")}>
					{rows.map((row) => (
						<tr key={row.key} className={cn(!compact && "border-t")}>
							<th scope="row" className={cn(cell, "text-start font-normal")}>
								{row.head}
							</th>
							{row.cells.map((value, index) => (
								<td
									key={columns[index]?.key ?? index}
									className={cn(cell, "text-end")}
								>
									{value}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
