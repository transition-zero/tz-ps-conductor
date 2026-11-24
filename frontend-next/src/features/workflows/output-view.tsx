import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { PreviewTable } from "@tz-ps-conductor/sdk/generated/model/previewTable";
import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import { useState } from "react";
import { formatValue, isValueObject } from "@/features/workflows/values";
import { shownNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";
import { CheckIcon, CopyIcon } from "@/ui/icons";
import { ScrollArea, ScrollBar } from "@/ui/scroll-area";

// A run's or a version's id: 32 hex digits, or a long one that reads as such.
const LONG_ID = /^[0-9a-f]{16,}$/i;

/** An id cut to its first eight, the whole on hover, with a copy action. */
export function OutputViewId({ id }: { id: string }) {
	const { t } = useLingui();
	const [copied, setCopied] = useState(false);
	return (
		<span className="inline-flex items-center gap-1 font-mono" title={id}>
			{id.slice(0, 8)}
			<button
				type="button"
				aria-label={t`Copy ${id}`}
				onClick={() => {
					void navigator.clipboard?.writeText(id);
					setCopied(true);
					setTimeout(() => setCopied(false), 1200);
				}}
				className="grid size-4 place-items-center rounded-sm text-foreground-faint hover:bg-accent hover:text-foreground"
			>
				{copied ? (
					<CheckIcon className="size-3" />
				) : (
					<CopyIcon className="size-3" />
				)}
			</button>
		</span>
	);
}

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
	if (
		isValueObject(value) &&
		typeof value.project === "string" &&
		typeof value.name === "string"
	)
		return (
			<div className={cn("flex items-center gap-2 text-xs", className)}>
				<span className="text-foreground-faint">{t`Saved`}</span>
				<Link
					to="/projects/$project/networks/$name"
					params={{ project: value.project, name: value.name }}
					className="font-medium text-brand hover:underline"
				>
					{`${value.project} / ${value.name}`}
				</Link>
				{typeof value.version_id === "string" && (
					<OutputViewId id={value.version_id} />
				)}
			</div>
		);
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
								{typeof field === "boolean" ? (
									field ? (
										t`Yes`
									) : (
										t`No`
									)
								) : typeof field === "string" && LONG_ID.test(field) ? (
									<OutputViewId id={field} />
								) : (
									text(field)
								)}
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
						{/* A list of whole numbers is years or counts, never grouped as thousands. */}
						{Number.isInteger(item) ? String(item) : text(item)}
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
		<ScrollArea className="max-h-72 w-full">
			<table className="w-full border-collapse text-xs tabular-nums">
				<thead className="sticky top-0 z-10 bg-card">
					<tr>
						{table.columns.map((column, index) => (
							<th
								key={column}
								className={cn(
									"border-b px-2.5 py-1 text-start font-semibold whitespace-nowrap text-foreground-faint",
									shown.some((row) => typeof row[index] === "number") &&
										"text-end",
								)}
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
	const [chosen, setChosen] = useState<string>();
	const table =
		preview.tables.find((held) => held.name === chosen) ?? preview.tables[0];
	// A series table, `Generator.p`, sits under its component's tab.
	const groups: { name: string; tables: typeof preview.tables }[] = [];
	for (const held of preview.tables) {
		const name = held.name.split(".")[0] ?? held.name;
		const group = groups.find((existing) => existing.name === name);
		if (group === undefined) groups.push({ name, tables: [held] });
		else group.tables.push(held);
	}
	const groupName = table?.name.split(".")[0] ?? "";
	if (table === undefined) return null;
	const shown = Math.min(rows ?? table.rows.length, table.rows.length);
	const first = i18n.number(shown);
	const all = i18n.number(table.row_count);
	return (
		<div className={cn("grid gap-2", className)}>
			{groups.length > 1 && (
				<div
					role="tablist"
					aria-label={t`Tables`}
					className="no-scrollbar flex max-w-full scroll-fade-x gap-0.5 overflow-x-auto"
				>
					{groups.map((group) => (
						<button
							key={group.name}
							type="button"
							role="tab"
							aria-selected={group.name === groupName}
							onClick={() => setChosen(group.tables[0]?.name ?? group.name)}
							className={cn(
								"shrink-0 rounded-md px-2 py-0.5 text-xs whitespace-nowrap hover:bg-accent",
								group.name === groupName &&
									"bg-brand-soft font-semibold text-brand hover:bg-brand-soft",
							)}
						>
							{group.name}
						</button>
					))}
				</div>
			)}
			{(groups.find((group) => group.name === groupName)?.tables.length ?? 0) >
				1 && (
				<div
					role="tablist"
					aria-label={t`Series of ${groupName}`}
					className="no-scrollbar flex max-w-full scroll-fade-x gap-0.5 overflow-x-auto"
				>
					{groups
						.find((group) => group.name === groupName)
						?.tables.map((held) => (
							<button
								key={held.name}
								type="button"
								role="tab"
								aria-selected={held === table}
								onClick={() => setChosen(held.name)}
								className={cn(
									"shrink-0 rounded-md border border-transparent px-1.5 py-0.5 font-mono text-xs whitespace-nowrap text-foreground-secondary hover:bg-accent",
									held === table &&
										"border-border-strong bg-card text-foreground",
								)}
							>
								{held.name === groupName
									? t`values`
									: held.name.slice(groupName.length + 1)}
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
