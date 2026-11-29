import { useLingui } from "@lingui/react/macro";
import { memo, useState } from "react";
import { cn } from "@/lib/utils";
import { ArrowRightIcon } from "@/ui/icons";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import type { FittedColumn } from "./fit";
import { NOT_IMPORTED } from "./import-sheet";

// What a file column does: left out (and why), refused, or written.
export type ImportSheetRow =
	| { kind: "skipped"; unmatched: boolean; blank: boolean; created?: string }
	| { kind: "refused"; problem: string }
	| {
			kind: "ready";
			replaces: boolean;
			column: FittedColumn;
			warning: string | undefined;
	  };

/** Each file column but the time column, with the component it goes to and the outcome. */
export function ImportSheetColumns({
	columns,
	names,
	targets,
	components,
	noun,
	rows,
	disabled,
	onTarget,
}: {
	columns: readonly number[];
	// Every file column's name, by index.
	names: readonly string[];
	targets: Readonly<Record<number, string>>;
	components: readonly string[];
	noun: string;
	rows: ReadonlyMap<number, ImportSheetRow>;
	disabled: boolean;
	onTarget: (column: number, target: string) => void;
}) {
	const { t } = useLingui();
	return (
		<ScrollArea className="flex max-h-80 min-h-0 flex-col rounded-lg border">
			<ul aria-label={t`Columns`} className="m-0 list-none divide-y p-0">
				{columns.map((index) => (
					<ColumnRow
						key={index}
						index={index}
						name={names[index] ?? ""}
						target={targets[index] ?? NOT_IMPORTED}
						components={components}
						noun={noun}
						row={rows.get(index)}
						disabled={disabled}
						onTarget={onTarget}
					/>
				))}
			</ul>
		</ScrollArea>
	);
}

const NONE = "\u0000none";

const ColumnRow = memo(function ColumnRow({
	index,
	name,
	target,
	components,
	noun,
	row,
	disabled,
	onTarget,
}: {
	index: number;
	name: string;
	target: string;
	components: readonly string[];
	noun: string;
	row: ImportSheetRow | undefined;
	disabled: boolean;
	onTarget: (column: number, target: string) => void;
}) {
	const { t } = useLingui();
	// A sheet of hundreds of columns lists every component only in the open select.
	const [picking, setPicking] = useState(false);
	const skipped = target === NOT_IMPORTED;
	return (
		<li
			aria-label={name}
			className="flex items-center gap-2 px-3 py-1.5 text-sm"
		>
			<span className="w-38 shrink-0 truncate" title={name}>
				{name}
			</span>
			<ArrowRightIcon
				aria-hidden="true"
				className="size-4 w-6 shrink-0 text-foreground-secondary"
			/>
			<Select
				open={picking}
				onOpenChange={setPicking}
				disabled={disabled}
				value={skipped ? NONE : target}
				onValueChange={(next) => {
					if (next !== null)
						onTarget(index, next === NONE ? NOT_IMPORTED : next);
				}}
			>
				<SelectTrigger
					aria-label={t`${name} goes to`}
					size="sm"
					className={cn(
						"w-50 shrink-0",
						skipped && "text-foreground-secondary",
					)}
				>
					<SelectValue>
						{(value: string) => (value === NONE ? t`Not imported` : value)}
					</SelectValue>
				</SelectTrigger>
				<SelectContent>
					{picking && (
						<>
							<SelectItem value={NONE}>{t`Not imported`}</SelectItem>
							{components.map((option) => (
								<SelectItem key={option} value={option}>
									{option}
								</SelectItem>
							))}
						</>
					)}
				</SelectContent>
			</Select>
			<ColumnResult row={row} noun={noun} />
		</li>
	);
});

function ColumnResult({
	row,
	noun,
}: {
	row: ImportSheetRow | undefined;
	noun: string;
}) {
	const { t } = useLingui();
	if (row === undefined) return <span />;
	if (row.kind === "skipped")
		return (
			<span className="min-w-0 text-foreground-secondary">
				{row.blank
					? t`Empty`
					: row.created !== undefined
						? t`${row.created} is not saved yet`
						: row.unmatched
							? t`No ${noun} by this name`
							: t`Not imported`}
			</span>
		);
	if (row.kind === "refused")
		return <span className="min-w-0 text-destructive">{row.problem}</span>;
	return (
		<span className="grid min-w-0">
			<span>{row.replaces ? t`Replaces its series` : t`New series`}</span>
			{row.warning !== undefined && (
				<span className="text-xs text-warning">{row.warning}</span>
			)}
		</span>
	);
}

/** The file column holding the times, and why the fit refused it. */
export function ImportSheetColumnsTime({
	value,
	names,
	problem,
	disabled,
	onChange,
}: {
	value: number;
	names: readonly string[];
	problem: string | undefined;
	disabled: boolean;
	onChange: (next: number) => void;
}) {
	const { t } = useLingui();
	const items = names.map((label, index) => ({ value: String(index), label }));
	return (
		<div className="grid w-56 gap-1">
			<Label
				htmlFor="import-sheet-time"
				className="text-xs text-foreground-secondary"
			>
				{t`Time column`}
			</Label>
			<Select
				disabled={disabled}
				value={String(value)}
				items={items}
				onValueChange={(next) => {
					if (next !== null) onChange(Number(next));
				}}
			>
				<SelectTrigger
					id="import-sheet-time"
					className="w-full"
					aria-invalid={problem !== undefined}
					aria-describedby={
						problem === undefined ? undefined : "import-sheet-time-problem"
					}
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{items.map((each) => (
						<SelectItem key={each.value} value={each.value}>
							{each.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{problem !== undefined && (
				<p
					id="import-sheet-time-problem"
					role="alert"
					className="m-0 text-sm text-destructive"
				>
					{problem}
				</p>
			)}
		</div>
	);
}
