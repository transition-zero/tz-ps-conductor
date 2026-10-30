import { cn } from "cn";
import { type ReactNode, useMemo, useState } from "react";
import { Badge } from "#/ui/components/badge";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import type { CsvTable } from "./csv";

const PREVIEW_ROWS = 8;
const SHOWN_COLUMNS = 20;

function columnName(index: number, header: string | undefined) {
	const name = header?.trim();
	return name ? `Column ${index + 1}: ${name}` : `Column ${index + 1}`;
}

export function ColumnPicker({
	table: { columns, rows },
	roles,
	onPick,
	children,
}: {
	table: CsvTable;
	/** Column index -> the role it is read as. */
	roles: ReadonlyMap<number, string>;
	onPick: (column: number) => void;
	children?: ReactNode;
}) {
	const [picking, setPicking] = useState(false);
	const indexes = Array.from(
		{ length: Math.min(columns, SHOWN_COLUMNS) },
		(_, index) => index,
	);
	const listed = [...roles.keys()].find((index) => index >= SHOWN_COLUMNS);
	const preview = useMemo(() => {
		const shown: CsvTable["rows"] = [];
		for (const row of rows) {
			if (row.cells.some((cell) => cell.trim() !== "")) {
				shown.push(row);
				if (shown.length === PREVIEW_ROWS) {
					break;
				}
			}
		}
		return shown;
	}, [rows]);
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<p className="text-muted-foreground text-xs">
				{columns > SHOWN_COLUMNS ? "" : `The file has ${columns} columns. `}
				Click a column's header to choose what it is read as.
			</p>
			{children}
			{columns > SHOWN_COLUMNS && (
				<div className="flex items-center gap-2 text-muted-foreground text-xs">
					<span>
						{SHOWN_COLUMNS} of {columns} columns
					</span>
					<Select
						open={picking}
						onOpenChange={setPicking}
						value={listed === undefined ? null : String(listed)}
						onValueChange={(next) => {
							if (next !== null) {
								onPick(Number(next));
							}
						}}
					>
						<SelectTrigger aria-label="Pick a column" size="sm">
							<SelectValue>
								{listed === undefined
									? "Pick a column"
									: columnName(listed, preview[0]?.cells[listed])}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							{picking &&
								Array.from({ length: columns }, (_, index) =>
									String(index),
								).map((value) => (
									<SelectItem key={value} value={value}>
										{columnName(
											Number(value),
											preview[0]?.cells[Number(value)],
										)}
									</SelectItem>
								))}
						</SelectContent>
					</Select>
				</div>
			)}
			<div className="max-w-full overflow-x-auto rounded-lg border">
				<table aria-label="File columns" className="w-full text-[0.8rem]">
					<thead>
						<tr className="border-b">
							{indexes.map((index) => {
								const role = roles.get(index);
								return (
									<th
										key={index}
										scope="col"
										className={cn(
											"p-0 text-start font-normal",
											role !== undefined && "bg-primary/10",
										)}
									>
										<button
											type="button"
											aria-label={
												role === undefined
													? `Column ${index + 1}`
													: `Column ${index + 1}: ${role}`
											}
											onClick={() => onPick(index)}
											className="flex h-8 w-full items-center gap-1.5 whitespace-nowrap px-2 text-muted-foreground text-xs outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
										>
											Column {index + 1}
											{role !== undefined && <Badge>{role}</Badge>}
										</button>
									</th>
								);
							})}
						</tr>
					</thead>
					<tbody className="font-mono">
						{preview.map(({ row, cells }) => (
							<tr key={row} className="border-b last:border-b-0">
								{indexes.map((index) => (
									<td
										key={index}
										className={cn(
											"max-w-48 truncate px-2 py-1",
											roles.has(index)
												? "bg-primary/10"
												: "text-muted-foreground",
										)}
									>
										{cells[index] ?? ""}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}
