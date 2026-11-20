import { useStore } from "@tanstack/react-form";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSeriesWrite } from "@tz-ps-conductor/sdk/generated/model/networkSeriesWrite";
import {
	memo,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { singular, typeLabel } from "#/features/components/type-label";
import { useAppForm } from "#/features/forms/app-form";
import { FieldControl } from "#/features/forms/field-message";
import { LineChart } from "#/lib/chart/line-chart";
import { formatCount, plural } from "#/lib/format-number";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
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
import { type CsvRead, readSeriesHeader } from "./csv";
import {
	type Between,
	blankColumns,
	type Finer,
	type Fit,
	type FittedColumn,
	fileSpan,
	fitSummary,
	fitTable,
	readAxis,
	readSeriesTable,
	tableHeaders,
	timeColumnOf,
	type YearMatch,
} from "./fit";
import { FitSection } from "./fit-section";
import { IMPORT_CAP, listed, matchByName, NOT_IMPORTED } from "./import-sheet";
import { fileProblem } from "./load-series-dialog";
import { SaveProblems, SeriesWriteDialog, useSeriesPatch } from "./series-save";
import { trackSeriesWritten } from "./track-series";

const PREVIEW_DAYS = 7;

const NO_NAMES: readonly string[] = [];

interface ImportSheetDialogProps {
	network: Network;
	type: string;
	componentType: string;
	field: FieldDescription;
	components: readonly ComponentBody[];
	// Components the draft creates: a column naming one is not imported, since it
	// holds nothing saved to write to.
	unsaved?: readonly string[];
	// Each component holding a series, with its length, from the series index.
	held: Readonly<Record<string, number>>;
	// The version the index was read at, which the write must still find current.
	version: string;
	// A paste read as the file, as a drop is.
	pasted?: File;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function ImportSheetDialog({
	open,
	onOpenChange,
	...props
}: ImportSheetDialogProps) {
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
			className="sm:max-w-4xl"
			contentProps={drop.targetProps}
		>
			{(body) => (
				<ImportSheet {...props} {...body} over={drop.over} receive={receive} />
			)}
		</SeriesWriteDialog>
	);
}

interface SheetValues {
	file: File | undefined;
	table: CsvRead | undefined;
	time: number;
	// File column -> the component it goes to, or NOT_IMPORTED.
	targets: Record<number, string>;
	years: YearMatch;
	between: Between;
	finer: Finer;
}

type Row =
	| { kind: "skipped"; unmatched: boolean; blank: boolean; unsaved?: string }
	| { kind: "refused"; problem: string }
	| {
			kind: "ready";
			replaces: boolean;
			column: FittedColumn;
			warning: string | undefined;
	  };

function ImportSheet({
	network,
	type,
	componentType,
	field: { name: attribute, unit },
	components,
	unsaved = NO_NAMES,
	held,
	version,
	pasted,
	over,
	receive,
	onSubmittingChange,
	onDone,
}: Omit<ImportSheetDialogProps, "open" | "onOpenChange"> & {
	over: boolean;
	receive: RefObject<((drop: FileDrop) => void) | undefined>;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const noun = useMemo(
		() => ({ one: singular(componentType), many: typeLabel(type) }),
		[componentType, type],
	);
	const names = useMemo(() => components.map(({ name }) => name), [components]);
	const axis = useMemo(
		() => readAxis(network.timesteps ?? []),
		[network.timesteps],
	);
	const { begin, save, reload, stale, problems, refusal } = useSeriesPatch(
		network,
		version,
	);
	const readyRef = useRef<
		{ patch: Record<string, ExtendedFloat[]>; description: string } | undefined
	>(undefined);

	const defaultValues: SheetValues = {
		file: undefined,
		table: undefined,
		time: 0,
		targets: {},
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
			const written = Object.keys(ready.patch).length;
			begin();
			onSubmittingChange(true);
			try {
				const { outcome, written: answer } = await save(
					{ [type]: { [attribute]: ready.patch } },
					{
						title: `Import ${attribute} for ${plural(written, noun.one, noun.many)}`,
						description: ready.description,
					},
				);
				if (outcome === "saved") {
					trackSeriesWritten("series_uploaded", [type]);
				}
				if (answer !== undefined) {
					toastImported(attribute, answer, held);
				}
				if (outcome !== "refused") {
					onDone();
				}
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const matchColumns = useCallback(
		(table: CsvRead, time: number): Record<number, string> => {
			if (!("rows" in table)) {
				return {};
			}
			const headers = tableHeaders(table);
			const blank = blankColumns(table);
			const indexes = Array.from(
				{ length: table.columns },
				(_, index) => index,
			).filter((index) => index !== time);
			const found = matchByName(
				indexes.map((index) =>
					headers?.[index] ? readSeriesHeader(headers[index]).name : undefined,
				),
				names,
			);
			return Object.fromEntries(
				indexes.map((index, at) => [
					index,
					blank.has(index) ? NOT_IMPORTED : (found[at] ?? NOT_IMPORTED),
				]),
			);
		},
		[names],
	);

	const load = (file: File | undefined) => {
		if (file === undefined || form.state.isSubmitting) {
			return;
		}
		form.setFieldValue("file", file);
		form.setFieldValue("table", undefined);
		if (fileProblem(file) !== undefined) {
			return;
		}
		void file.text().then(
			(text) => {
				if (form.getFieldValue("file") !== file) {
					return;
				}
				const table = readSeriesTable(text);
				const time = "rows" in table ? timeColumnOf(table) : 0;
				form.setFieldValue("time", time);
				form.setFieldValue("targets", matchColumns(table, time));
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

	const { file, table, time, targets, years, between, finer } = useStore(
		form.store,
		(state) => state.values,
	);
	const parsed = table !== undefined && "rows" in table ? table : undefined;
	const headers = useMemo(
		() => (parsed === undefined ? undefined : tableHeaders(parsed)),
		[parsed],
	);
	const columnNames = useMemo(
		() =>
			parsed === undefined
				? []
				: Array.from(
						{ length: parsed.columns },
						(_, index) => headers?.[index] || `Column ${index + 1}`,
					),
		[parsed, headers],
	);
	const columns = useMemo(
		() => columnNames.flatMap((_, index) => (index === time ? [] : [index])),
		[columnNames, time],
	);
	const auto = useMemo(
		() => (parsed === undefined ? {} : matchColumns(parsed, time)),
		[parsed, time, matchColumns],
	);
	const blank = useMemo(
		() => (parsed === undefined ? new Set<number>() : blankColumns(parsed)),
		[parsed],
	);

	const mappedKey = columns
		.filter((index) => targets[index] !== NOT_IMPORTED)
		.join(",");
	const mapped = useMemo(
		() => (mappedKey === "" ? [] : mappedKey.split(",").map(Number)),
		[mappedKey],
	);
	const values = mapped.length * axis.labels.length;
	const overCap = values > IMPORT_CAP;
	const fit = useMemo(
		() =>
			parsed === undefined || overCap || mapped.length === 0
				? undefined
				: fitTable(parsed, { time, values: mapped }, axis, {
						years,
						between,
						finer,
					}),
		[parsed, time, mapped, axis, years, between, finer, overCap],
	);
	const fitted = fit !== undefined && "columns" in fit ? fit : undefined;

	const rows = useMemo(() => {
		const result = new Map<number, Row>();
		const taken = new Map<string, number>();
		for (const index of columns) {
			const target = targets[index];
			if (target === undefined || target === NOT_IMPORTED) {
				const header = headers?.[index];
				result.set(index, {
					kind: "skipped",
					unmatched: auto[index] === NOT_IMPORTED,
					blank: blank.has(index),
					unsaved:
						auto[index] === NOT_IMPORTED && header
							? matchByName([readSeriesHeader(header).name], unsaved)[0]
							: undefined,
				});
				continue;
			}
			const earlier = taken.get(target);
			if (earlier !== undefined) {
				result.set(index, {
					kind: "refused",
					problem: `${columnNames[earlier]} goes to ${target} too. Each ${noun.one} takes one column.`,
				});
				continue;
			}
			taken.set(target, index);
			const read = fitted?.columns[mapped.indexOf(index)];
			if (read === undefined) {
				continue;
			}
			if ("problem" in read) {
				result.set(index, { kind: "refused", problem: read.problem });
				continue;
			}
			const header = headers?.[index]
				? readSeriesHeader(headers[index])
				: undefined;
			result.set(index, {
				kind: "ready",
				replaces: held[target] !== undefined,
				column: read,
				warning:
					header?.unit !== undefined && header.unit !== unit
						? `Headed ${header.unit}; ${attribute} is ${unit === null ? "unitless" : `in ${unit}`}.`
						: undefined,
			});
		}
		return result;
	}, [
		columns,
		targets,
		auto,
		blank,
		columnNames,
		noun.one,
		fitted,
		mapped,
		headers,
		unsaved,
		held,
		unit,
		attribute,
	]);

	const ready = [...rows.values()].flatMap((row) =>
		row.kind === "ready" ? [row] : [],
	);
	const refused = [...rows.values()].some(({ kind }) => kind === "refused");
	const replaced = ready.filter(({ replaces }) => replaces).length;
	const added = ready.length - replaced;
	const skipped = columns.length - mapped.length;
	const matched = new Set(
		mapped
			.filter((index) => rows.get(index)?.kind !== "refused")
			.map((index) => targets[index]),
	).size;
	const reached = new Set(
		Object.values(targets).filter((target) => target !== NOT_IMPORTED),
	);
	const emptied = new Set(
		matchByName(
			[...blank].map((index) =>
				headers?.[index] ? readSeriesHeader(headers[index]).name : undefined,
			),
			names,
		),
	);
	const unreached = names.filter(
		(name) => !reached.has(name) && !emptied.has(name),
	);

	const patch = useMemo(() => {
		const written: Record<string, ExtendedFloat[]> = {};
		for (const index of columns) {
			const row = rows.get(index);
			const target = targets[index];
			if (row?.kind === "ready" && target !== undefined) {
				written[target] = row.column.values;
			}
		}
		return written;
	}, [columns, rows, targets]);

	const fileText =
		file === undefined
			? undefined
			: (fileProblem(file, "an import") ??
				(table !== undefined && "problem" in table
					? table.problem
					: parsed !== undefined && parsed.columns < 2
						? "The file needs a time column and a value column."
						: undefined));
	const timeText =
		fit !== undefined && "problem" in fit ? fit.problem : undefined;
	const canWrite =
		fitted !== undefined &&
		timeText === undefined &&
		!refused &&
		ready.length > 0;
	const plan = useMemo(
		() =>
			canWrite && file !== undefined
				? { patch, description: versionText(file, fitted) }
				: undefined,
		[canWrite, file, patch, fitted],
	);
	useLayoutEffect(() => {
		readyRef.current = plan;
	}, [plan]);

	const setTarget = useCallback(
		(index: number, target: string) =>
			form.setFieldValue("targets", (current) => ({
				...current,
				[index]: target,
			})),
		[form],
	);

	const summary = [
		added > 0 ? `${plural(added, "new series", "new series")}` : undefined,
		replaced > 0 ? `${formatCount(replaced)} replaced` : undefined,
		skipped > 0
			? plural(skipped, "column not imported", "columns not imported")
			: undefined,
	].filter((part) => part !== undefined);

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
				<DialogTitle>Import {attribute}</DialogTitle>
			</DialogHeader>
			<SaveProblems
				name={network.name}
				stale={stale}
				onReload={() => void reload()}
				refusal={refusal.form}
				problems={problems}
			/>
			<Field data-invalid={fileText !== undefined}>
				<FieldLabel htmlFor="import-sheet-file">File</FieldLabel>
				<FieldControl error={fileText} place="top-end">
					<FileDropZone
						id="import-sheet-file"
						accept={[".csv"]}
						file={file}
						detail={
							parsed === undefined
								? undefined
								: `${plural(parsed.rows.length - (headers === undefined ? 0 : 1), "row")} · ${plural(parsed.columns, "column")}`
						}
						over={over}
						labels={{
							prompt: "Drop a .csv file of up to 50 MB here, or",
							overHint: "Drop anywhere on this dialog.",
						}}
						onFiles={(files) => load(files[0])}
					/>
				</FieldControl>
			</Field>
			{parsed !== undefined && parsed.columns >= 2 && (
				<>
					<div className="flex flex-wrap items-end justify-between gap-3">
						<Field className="w-56" data-invalid={timeText !== undefined}>
							<FieldLabel htmlFor="import-sheet-time">Time column</FieldLabel>
							<FieldControl error={timeText}>
								<Select
									value={String(time)}
									onValueChange={(next) => {
										if (next !== null) {
											const chosen = Number(next);
											form.setFieldValue("time", chosen);
											form.setFieldValue(
												"targets",
												matchColumns(parsed, chosen),
											);
										}
									}}
								>
									<SelectTrigger id="import-sheet-time" className="w-full">
										<SelectValue>
											{(value) => columnNames[Number(value)]}
										</SelectValue>
									</SelectTrigger>
									<SelectContent>
										{columnNames.map((name, index) => (
											// biome-ignore lint/suspicious/noArrayIndexKey: headers can repeat; a column is its place
											<SelectItem key={index} value={String(index)}>
												{name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</FieldControl>
						</Field>
						<p className="text-muted-foreground text-sm">
							{formatCount(matched)} of {plural(columns.length, "column")}{" "}
							matched
						</p>
					</div>
					{overCap && (
						<Alert variant="destructive">
							<AlertDescription>
								This would write {formatCount(values)} values, over the limit of{" "}
								{formatCount(IMPORT_CAP)}. Leave some columns out.
							</AlertDescription>
						</Alert>
					)}
					<ul
						aria-label="Columns"
						className="max-h-80 divide-y overflow-auto rounded-lg border"
					>
						{columns.map((index) => (
							<ColumnRow
								key={index}
								index={index}
								name={columnNames[index] ?? ""}
								target={targets[index] ?? NOT_IMPORTED}
								names={names}
								noun={noun.one}
								labels={axis.labels}
								row={rows.get(index)}
								step={axis.kind === "dated" ? axis.step : 0}
								onTarget={setTarget}
							/>
						))}
					</ul>
					{fitted !== undefined && (
						<FitSection
							idPrefix="import-sheet"
							fit={fitted}
							notes={fitSummary(fitted)}
							onYearsChange={(next) => form.setFieldValue("years", next)}
							onBetweenChange={(next) => form.setFieldValue("between", next)}
							onFinerChange={(next) => form.setFieldValue("finer", next)}
						/>
					)}
					{unreached.length > 0 && (
						<p className="text-muted-foreground text-sm">
							{listed(unreached)}{" "}
							{unreached.length === 1
								? "gets no column and keeps what it holds."
								: "get no column and keep what they hold."}
						</p>
					)}
				</>
			)}
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
					<DialogFooter className="items-center sm:justify-between">
						<p className="text-muted-foreground text-sm">
							{summary.length > 0 && <span>{summary.join(" · ")}</span>}
						</p>
						<div className="flex gap-2">
							<Button
								type="button"
								variant="outline"
								disabled={submitting}
								onClick={onDone}
							>
								Cancel
							</Button>
							<Button type="submit" disabled={submitting || !canWrite}>
								{submitting
									? "Importing…"
									: `Import ${plural(ready.length, "series", "series")}`}
							</Button>
						</div>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}

function versionText(file: File, fit: Fit): string {
	const between = !fit.offers.between
		? []
		: fit.choices.between === "line"
			? ["A straight line between the file's values."]
			: ["The last value held between the file's values."];
	return [
		`Imported from ${file.name}: ${fileSpan(fit)}.`,
		...between,
		...fitSummary(fit),
	].join(" ");
}

const NONE = "\u0000none";

const ColumnRow = memo(function ColumnRow({
	index,
	name,
	target,
	names,
	noun,
	labels,
	row,
	step,
	onTarget,
}: {
	index: number;
	name: string;
	target: string;
	names: readonly string[];
	noun: string;
	labels: readonly string[];
	row: Row | undefined;
	step: number;
	onTarget: (index: number, target: string) => void;
}) {
	const [picking, setPicking] = useState(false);
	const preview =
		step > 0
			? Math.max(2, Math.round((PREVIEW_DAYS * 86_400_000) / step))
			: 168;
	return (
		<li
			aria-label={name}
			className="grid grid-cols-[minmax(0,1fr)_9rem_14rem] items-center gap-3 px-3 py-2 [content-visibility:auto] md:grid-cols-[minmax(0,1fr)_12rem_16rem_14rem]"
		>
			<span className="truncate font-mono text-xs" title={name}>
				{name}
			</span>
			<div className="hidden md:block">
				{row?.kind === "ready" && (
					<LazyChart
						labels={labels}
						values={row.column.values}
						steps={preview}
						label={`First week of ${name}`}
					/>
				)}
			</div>
			<Select
				open={picking}
				onOpenChange={setPicking}
				value={target === NOT_IMPORTED ? NONE : target}
				onValueChange={(next) => {
					if (next !== null) {
						onTarget(index, next === NONE ? NOT_IMPORTED : next);
					}
				}}
			>
				<SelectTrigger
					aria-label={`${name} goes to`}
					size="sm"
					className="w-full"
				>
					<SelectValue>
						{(value) => (value === NONE ? "Not imported" : value)}
					</SelectValue>
				</SelectTrigger>
				<SelectContent>
					{picking && (
						<>
							<SelectItem value={NONE}>Not imported</SelectItem>
							{names.map((option) => (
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

function ColumnResult({ row, noun }: { row: Row | undefined; noun: string }) {
	if (row === undefined) {
		return <span />;
	}
	if (row.kind === "skipped") {
		return (
			<span className="text-muted-foreground text-sm">
				{row.blank
					? "Empty"
					: row.unsaved !== undefined
						? `${row.unsaved} is not saved yet`
						: row.unmatched
							? `No ${noun} by this name`
							: "Not imported"}
			</span>
		);
	}
	if (row.kind === "refused") {
		return <span className="text-destructive text-sm">{row.problem}</span>;
	}
	return (
		<span className="grid text-sm">
			<span>{row.replaces ? "Replaces its series" : "New series"}</span>
			{row.warning !== undefined && (
				<span className="text-warning text-xs">{row.warning}</span>
			)}
		</span>
	);
}

function LazyChart({
	labels,
	values,
	steps,
	label,
}: {
	labels: readonly string[];
	values: readonly ExtendedFloat[];
	steps: number;
	label: string;
}) {
	const host = useRef<HTMLDivElement>(null);
	const [visible, setVisible] = useState(
		typeof IntersectionObserver === "undefined",
	);
	useEffect(() => {
		const element = host.current;
		if (element === null || typeof IntersectionObserver === "undefined") {
			return;
		}
		const observer = new IntersectionObserver(([entry]) =>
			setVisible(entry?.isIntersecting ?? false),
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return (
		<div ref={host} className="h-10 w-full">
			{visible && (
				<LineChart
					compact
					labels={labels}
					values={values}
					label={label}
					height={40}
					initialSteps={steps}
				/>
			)}
		</div>
	);
}

// What the server found changed, as the columns the person mapped: new where the
// component held no series.
function toastImported(
	attribute: string,
	{ created, changed, unchanged }: NetworkSeriesWrite,
	held: Readonly<Record<string, number>>,
) {
	const replaced = changed.filter(
		({ component }) => held[component] !== undefined,
	).length;
	const added = changed.length - replaced;
	const parts = [
		added > 0 ? `${formatCount(added)} new` : undefined,
		replaced > 0 ? `${formatCount(replaced)} replaced` : undefined,
		unchanged.length > 0
			? `${formatCount(unchanged.length)} unchanged`
			: undefined,
	].filter((part) => part !== undefined);
	if (created) {
		toast.success(`Imported ${attribute}: ${parts.join(", ")}.`);
	} else {
		toast(`Nothing changed: ${parts.join(", ")}.`);
	}
}
