import { useLingui } from "@lingui/react/macro";
import type { PreviewTable } from "@tz-ps-conductor/sdk/generated/model/previewTable";
import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import { useState } from "react";
import { formatValue, isValueObject } from "@/features/workflows/values";
import { shownNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";
import { ScrollArea, ScrollBar } from "@/ui/scroll-area";

function useCellText() {
	const { i18n } = useLingui();
	return (value: unknown) =>
		typeof value === "number" ? shownNumber(i18n, value) : formatValue(value);
}

/** A preview's plain values: a number, a list, or a field per row. */
export function OutputViewValue({
	value,
	className,
}: {
	value: unknown;
	className?: string;
}) {
	const { t } = useLingui();
	const text = useCellText();
	if (value === null || value === undefined) return null;
	if (isValueObject(value)) {
		return (
			<dl className={cn("grid gap-y-1 text-xs tabular-nums", className)}>
				{Object.entries(value)
					.filter(([, field]) => field !== null && field !== undefined)
					.map(([name, field]) => (
						<div key={name} className="flex gap-3.5">
							<dt className="w-24 shrink-0 text-foreground-faint">
								{name.replaceAll("_", " ")}
							</dt>
							<dd className="min-w-0 break-words">
								{typeof field === "boolean"
									? field
										? t`Yes`
										: t`No`
									: text(field)}
							</dd>
						</div>
					))}
			</dl>
		);
	}
	if (Array.isArray(value))
		return (
			<div
				className={cn("flex flex-wrap gap-1 text-xs tabular-nums", className)}
			>
				{value.map((item) => (
					<span
						key={JSON.stringify(item)}
						className="rounded-md bg-accent px-1.5 py-0.5"
					>
						{text(item)}
					</span>
				))}
			</div>
		);
	return (
		<div className={cn("text-lg font-semibold tabular-nums", className)}>
			{text(value)}
		</div>
	);
}

/** One table of a preview, its numbers to the end. */
export function OutputViewTable({
	table,
	rows,
}: {
	table: PreviewTable;
	rows?: number;
}) {
	const text = useCellText();
	const shown = rows === undefined ? table.rows : table.rows.slice(0, rows);
	return (
		<ScrollArea className="w-full">
			<table className="w-full border-collapse text-xs tabular-nums">
				<thead>
					<tr>
						{table.columns.map((column) => (
							<th
								key={column}
								className="border-b px-2.5 py-1 text-start font-semibold whitespace-nowrap text-foreground-faint"
							>
								{column}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{shown.map((row) => (
						<tr key={JSON.stringify(row)} className="last:*:border-b-0">
							{table.columns.map((column, index) => (
								<td
									key={column}
									className={cn(
										"border-b px-2.5 py-1 whitespace-nowrap",
										typeof row[index] === "number" && "text-end",
									)}
								>
									{text(row[index])}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			<ScrollBar orientation="horizontal" />
		</ScrollArea>
	);
}

/** Tabs over a preview's tables, the first shown. */
export function OutputViewTables({
	preview,
	rows,
	className,
}: {
	preview: StepPreview;
	rows?: number;
	className?: string;
}) {
	const { t, i18n } = useLingui();
	const [chosen, setChosen] = useState(0);
	const table = preview.tables[chosen] ?? preview.tables[0];
	if (table === undefined) return null;
	const shown = Math.min(rows ?? table.rows.length, table.rows.length);
	const first = i18n.number(shown);
	const all = i18n.number(table.row_count);
	return (
		<div className={cn("grid gap-2", className)}>
			{preview.tables.length > 1 && (
				<div
					role="tablist"
					aria-label={t`Tables`}
					className="inline-flex w-fit max-w-full flex-wrap overflow-hidden rounded-md border border-border-strong bg-card"
				>
					{preview.tables.map((held, index) => (
						<button
							key={held.name}
							type="button"
							role="tab"
							aria-selected={held === table}
							onClick={() => setChosen(index)}
							className={cn(
								"border-e px-2.5 py-0.5 text-xs last:border-e-0 hover:bg-accent",
								held === table &&
									"bg-brand-soft font-semibold text-brand hover:bg-brand-soft",
							)}
						>
							{held.name}
						</button>
					))}
				</div>
			)}
			<div className="overflow-hidden rounded-lg border bg-card">
				<OutputViewTable table={table} rows={rows} />
			</div>
			<span className="text-xs text-foreground-faint">
				{shown < table.row_count
					? t`First ${first} of ${all} rows`
					: t`${all} rows`}
			</span>
		</div>
	);
}

/** A preview whole: its values, then its tables. */
export function OutputView({
	preview,
	rows,
	className,
}: {
	preview: StepPreview;
	rows?: number;
	className?: string;
}) {
	return (
		<div className={cn("grid gap-3", className)}>
			<OutputViewValue value={preview.value} />
			<OutputViewTables preview={preview} rows={rows} />
		</div>
	);
}
