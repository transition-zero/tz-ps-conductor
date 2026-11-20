import { useStore } from "@tanstack/react-form";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSeriesItem } from "@tz-ps-conductor/sdk/generated/model/networkSeriesItem";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { FieldControl } from "#/features/forms/field-message";
import { type ChartPoints, LineChart } from "#/lib/chart/line-chart";
import { formatNumber, plural } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import {
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Field, FieldLabel } from "#/ui/components/field";
import { FileDropZone } from "#/ui/components/file-drop-zone";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { type FileDrop, useFileDrop } from "#/ui/hooks/use-file-drop";
import { type CsvRead, type CsvTable, readValue } from "./csv";
import {
	type Between,
	type Finer,
	type Fit,
	type FittedColumn,
	fileSpan,
	fitSummary,
	fitTable,
	isExactFit,
	readAxis,
	readSeriesTable,
	resolution,
	tableHeaders,
	timeColumnOf,
	type YearMatch,
} from "./fit";
import { FitSection } from "./fit-section";
import type { SeriesAddress } from "./series-read";
import { SaveProblems, SeriesWriteDialog, useSeriesSave } from "./series-save";
import { trackSeriesWritten } from "./track-series";

export const MAX_BYTES = 50_000_000;

const PREVIEW_DAYS = 3;

interface LoadSeriesDialogProps {
	network: Network;
	address: SeriesAddress;
	// The series as held, or undefined where the field has none.
	held: NetworkSeriesItem | undefined;
	// What the field holds at every timestep without a series.
	fallback: ExtendedFloat | undefined;
	// Where given, the loaded series goes into the draft instead of a new version.
	intoDraft?: (values: ExtendedFloat[]) => void;
	// Where given, the loaded series goes back to the form that opened the dialog, which
	// shows it, so nothing is written or announced.
	intoForm?: (values: ExtendedFloat[]) => void;
	// A paste read as the file, as a drop is.
	pasted?: File;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function LoadSeriesDialog({
	open,
	onOpenChange,
	...props
}: LoadSeriesDialogProps) {
	const receive = useRef<((drop: FileDrop) => void) | undefined>(undefined);
	const drop = useFileDrop((dropped) => receive.current?.(dropped));
	return (
		<SeriesWriteDialog
			open={open}
			onOpenChange={(next) => {
				if (!next) {
					drop.reset();
				}
				onOpenChange(next);
			}}
			className="sm:max-w-2xl"
			contentProps={drop.targetProps}
		>
			{(body) => (
				<LoadSeries {...props} {...body} over={drop.over} receive={receive} />
			)}
		</SeriesWriteDialog>
	);
}

interface LoadValues {
	file: File | undefined;
	table: CsvRead | undefined;
	time: number;
	value: number;
	years: YearMatch;
	between: Between;
	finer: Finer;
}

const NO_TIME_NOTE = "No time column, so values were read in timestep order.";

export function fileProblem(
	file: File | undefined,
	action = "a load",
): string | undefined {
	if (file === undefined) {
		return undefined;
	}
	if (!file.name.toLowerCase().endsWith(".csv")) {
		return "Choose a .csv file.";
	}
	return file.size > MAX_BYTES
		? `The file is over 50 MB, the most ${action} takes.`
		: undefined;
}

// A lone numeric column holding one value per timestep, as a table keyed by the
// network's own timesteps.
function byTimestep(
	table: CsvTable,
	labels: readonly string[],
): CsvTable | undefined {
	if (table.columns !== 1) {
		return undefined;
	}
	const head = table.rows[0];
	const headed = tableHeaders(table) !== undefined;
	const body = headed ? table.rows.slice(1) : table.rows;
	if (
		body.length !== labels.length ||
		body.some(
			({ cells }) => readValue(cells[0] ?? "", table.delimiter) === undefined,
		)
	) {
		return undefined;
	}
	const rows = body.map(({ row, cells }, index) => ({
		row,
		cells: [labels[index] ?? "", cells[0] ?? ""],
	}));
	return {
		...table,
		columns: 2,
		rows:
			headed && head !== undefined
				? [{ row: head.row, cells: ["", head.cells[0] ?? ""] }, ...rows]
				: rows,
	};
}

function shown(value: ExtendedFloat): string {
	return typeof value === "number" ? formatNumber(value) : value;
}

function holding(
	held: NetworkSeriesItem | undefined,
	fallback: ExtendedFloat | undefined,
): string {
	if (held !== undefined) {
		return `A series of ${plural(held.values.length, "value")}`;
	}
	return fallback === undefined
		? "No series yet"
		: `No series yet · ${shown(fallback)} at every timestep`;
}

function versionDescription(
	file: File,
	fit: Fit,
	column: FittedColumn,
	name: string,
	positional: boolean,
): string {
	const between = !fit.offers.between
		? []
		: fit.choices.between === "line"
			? ["A straight line between the file's values."]
			: ["The last value held between the file's values."];
	return [
		`Loaded from ${file.name}, column ${name}: ${fileSpan(fit)}.`,
		...between,
		...(positional ? [NO_TIME_NOTE] : []),
		...fitSummary(fit, column),
	].join(" ");
}

function LoadSeries({
	network,
	address,
	held,
	fallback,
	intoDraft,
	intoForm,
	pasted,
	over,
	receive,
	onSubmittingChange,
	onDone,
}: Omit<LoadSeriesDialogProps, "open" | "onOpenChange"> & {
	over: boolean;
	receive: RefObject<((drop: FileDrop) => void) | undefined>;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { attribute, component } = address;
	const { save, reload, stale, refusal } = useSeriesSave({
		network,
		address,
		held,
	});
	const readyRef = useRef<{ values: ExtendedFloat[]; description: string }>(
		undefined,
	);
	const axis = useMemo(
		() => readAxis(network.timesteps ?? []),
		[network.timesteps],
	);

	const defaultValues: LoadValues = {
		file: undefined,
		table: undefined,
		time: 0,
		value: 1,
		years: "calendar",
		between: "line",
		finer: "mean",
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: async () => {
			const ready = readyRef.current;
			if (ready === undefined) {
				return;
			}
			if (intoForm !== undefined) {
				intoForm(ready.values);
				onDone();
				return;
			}
			if (intoDraft !== undefined) {
				intoDraft(ready.values);
				toast.success(`Loaded ${attribute} for ${component} into the draft.`);
				onDone();
				return;
			}
			onSubmittingChange(true);
			try {
				const outcome = await save(ready.values, {
					title: `Load ${attribute} for ${component}`,
					description: ready.description,
				});
				if (outcome === "unchanged") {
					toast("Nothing changed.");
				} else if (outcome === "saved") {
					trackSeriesWritten("series_uploaded", [address.type]);
					toast.success(`Loaded ${attribute} for ${component}.`);
				}
				if (outcome !== "refused") {
					onDone();
				}
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const load = (file: File | undefined) => {
		if (file === undefined || form.state.isSubmitting) {
			return;
		}
		form.setFieldValue("table", undefined);
		form.setFieldValue("file", file);
		if (fileProblem(file) !== undefined) {
			return;
		}
		void file.text().then(
			(text) => {
				if (form.getFieldValue("file") !== file) {
					return;
				}
				const table = readSeriesTable(text);
				if ("rows" in table) {
					const time = timeColumnOf(table);
					form.setFieldValue("time", time);
					form.setFieldValue("value", time === 0 ? 1 : 0);
				}
				form.setFieldValue("table", table);
			},
			() => {
				if (form.getFieldValue("file") === file) {
					form.setFieldValue("table", {
						problem: "The file could not be read.",
					});
				}
			},
		);
	};
	receive.current = (dropped) => load(dropped.files[0]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a pasted file is read once, when it arrives.
	useEffect(() => {
		if (pasted !== undefined) {
			load(pasted);
		}
	}, [pasted]);

	const { file, table, time, value, years, between, finer } = useStore(
		form.store,
		(state) => state.values,
	);
	const read = table !== undefined && "rows" in table ? table : undefined;
	const positional = useMemo(
		() => (read === undefined ? undefined : byTimestep(read, axis.labels)),
		[read, axis],
	);
	const parsed = positional ?? read;
	const names = useMemo(() => {
		if (read === undefined) {
			return [];
		}
		const headers = tableHeaders(read);
		return Array.from(
			{ length: read.columns },
			(_, index) => headers?.[index] || `Column ${index + 1}`,
		);
	}, [read]);
	const fit = useMemo(
		() =>
			parsed === undefined || parsed.columns < 2
				? undefined
				: fitTable(parsed, { time, values: [value] }, axis, {
						years,
						between,
						finer,
					}),
		[parsed, time, value, axis, years, between, finer],
	);
	const fitted = fit !== undefined && "columns" in fit ? fit : undefined;
	const column = fitted?.columns[0];
	const good = column !== undefined && "values" in column ? column : undefined;
	// A file without times is read by position, so there is no match to leave unsaid.
	const exact =
		fitted !== undefined &&
		good !== undefined &&
		positional === undefined &&
		isExactFit(fitted, good);
	const points = useMemo<ChartPoints | undefined>(
		() =>
			fitted === undefined || good === undefined || exact
				? undefined
				: { xs: fitted.pointXs, ys: good.pointValues },
		[fitted, good, exact],
	);

	const tableProblem =
		table !== undefined && "problem" in table
			? table.problem
			: parsed !== undefined && parsed.columns < 2
				? "The file needs a time column and a value column."
				: undefined;
	const timeProblem =
		fit !== undefined && "problem" in fit ? fit.problem : undefined;
	const valueProblem =
		column !== undefined && "problem" in column ? column.problem : undefined;
	const ready =
		file !== undefined && fitted !== undefined && good !== undefined
			? {
					values: good.values,
					description: versionDescription(
						file,
						fitted,
						good,
						names[positional === undefined ? value : 0] ?? "",
						positional !== undefined,
					),
				}
			: undefined;
	useEffect(() => {
		readyRef.current = ready;
	}, [ready]);

	const select = (
		id: string,
		label: string,
		chosen: number,
		columns: number[],
		problem: string | undefined,
		onChange: (column: number) => void,
	) => (
		<Field data-invalid={problem !== undefined}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<FieldControl error={problem}>
				<Select
					value={String(chosen)}
					onValueChange={(next) => {
						if (next !== null) {
							onChange(Number(next));
						}
					}}
					items={columns.map((index) => ({
						value: String(index),
						label: names[index] ?? "",
					}))}
				>
					<SelectTrigger id={id} className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{columns.map((index) => (
							<SelectItem key={index} value={String(index)}>
								{names[index]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</FieldControl>
		</Field>
	);

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid min-w-0 gap-4"
		>
			<DialogHeader>
				<DialogTitle>
					Load {attribute} for {component}
				</DialogTitle>
				<DialogDescription>{holding(held, fallback)}</DialogDescription>
			</DialogHeader>
			<SaveProblems
				name={network.name}
				stale={stale}
				onReload={() => void reload()}
				refusal={refusal.form}
			/>
			<form.Field
				name="file"
				validators={{ onChange: ({ value }) => fileProblem(value) }}
			>
				{(field) => {
					const message = field.state.meta.errors[0] ?? tableProblem;
					return (
						<Field data-invalid={message !== undefined}>
							<FieldLabel htmlFor="load-series-file">File</FieldLabel>
							<FieldControl error={message} place="top-end">
								<FileDropZone
									id="load-series-file"
									accept={[".csv"]}
									file={field.state.value}
									detail={
										read === undefined
											? undefined
											: `${plural(read.rows.length - (tableHeaders(read) === undefined ? 0 : 1), "row")} · ${plural(read.columns, "column")}`
									}
									over={over}
									labels={{
										prompt: "Drop a .csv file of up to 50 MB here, or",
										overHint: "Drop anywhere on this dialog.",
									}}
									onBlur={field.handleBlur}
									onFiles={(files) => load(files[0])}
								/>
							</FieldControl>
						</Field>
					);
				}}
			</form.Field>
			{read !== undefined && read.columns >= 2 && (
				<div className="grid gap-3 sm:grid-cols-2">
					{select(
						"load-series-time",
						"Time column",
						time,
						names.map((_, index) => index),
						timeProblem,
						(next) => {
							form.setFieldValue("time", next);
							if (next === value) {
								form.setFieldValue("value", next === 0 ? 1 : 0);
							}
						},
					)}
					{select(
						"load-series-value",
						"Value column",
						value,
						names.flatMap((_, index) => (index === time ? [] : [index])),
						valueProblem,
						(next) => form.setFieldValue("value", next),
					)}
				</div>
			)}
			{fitted !== undefined && good !== undefined && !exact && (
				<FitSection
					idPrefix="load-series"
					fit={fitted}
					notes={[
						...(positional !== undefined ? [NO_TIME_NOTE] : []),
						...fitSummary(fitted, good),
					]}
					onYearsChange={(next) => form.setFieldValue("years", next)}
					onBetweenChange={(next) => form.setFieldValue("between", next)}
					onFinerChange={(next) => form.setFieldValue("finer", next)}
				/>
			)}
			{fitted !== undefined && good !== undefined && (
				<figure className="grid min-w-0 gap-1.5 rounded-lg border p-3">
					<figcaption className="flex gap-4 text-muted-foreground text-xs">
						{!exact && (
							<span className="inline-flex items-center gap-1.5">
								<span
									aria-hidden
									className="size-2 rounded-full bg-warning-accent"
								/>
								File
							</span>
						)}
						<span className="inline-flex items-center gap-1.5">
							<span aria-hidden className="h-0.5 w-3.5 bg-chart-2" />
							{fitted.axis.kind === "dated"
								? `Loaded, ${resolution(fitted.axis.step)}`
								: "Loaded"}
						</span>
					</figcaption>
					<LineChart
						labels={fitted.axis.labels}
						values={good.values}
						points={points}
						isPositional={fitted.axis.kind === "labels"}
						label={
							exact
								? "The loaded series"
								: "The file's points and the fitted series"
						}
						height={150}
						initialSteps={
							fitted.axis.kind === "dated" && fitted.axis.step > 0
								? Math.max(
										2,
										Math.round((PREVIEW_DAYS * 86_400_000) / fitted.axis.step),
									)
								: undefined
						}
					/>
				</figure>
			)}
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
					<DialogFooter className="sticky -bottom-4 z-10 bg-muted">
						<Button
							type="button"
							variant="outline"
							disabled={submitting}
							onClick={onDone}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={submitting || ready === undefined}>
							{submitting
								? "Loading…"
								: `Load ${plural(axis.labels.length, "value")}`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
