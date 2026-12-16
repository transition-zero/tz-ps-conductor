import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { seriesPart } from "@/features/drafts/record";
import {
	axisFingerprint,
	changedSeries,
	type SeriesAddress,
} from "@/features/drafts/series-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { track } from "@/features/product-tips/track";
import { useWindowDropHandler } from "@/features/shell/use-window-drop-handler";
import type { CsvRead } from "@/lib/csv";
import { shownNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { FileUpIcon } from "@/ui/icons";
import { Label } from "@/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { MAX_BYTES } from "./constants";
import {
	type Between,
	byTimestep,
	type Finer,
	type Fit,
	type FittedColumn,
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
import { loadSeries } from "./load-series";
import { pastedFile } from "./pasted-file";
import { SeriesChart } from "./series-chart";
import { saveSeriesTemplate } from "./series-template";
import { useFileOverWindow } from "./use-file-over-window";
import { usePastedText } from "./use-pasted-text";

export interface LoadSeriesDialogProps {
	project: string;
	network: string;
	// The version the draft's series edits are bound to.
	version: string;
	address: SeriesAddress;
	createId?: string | null;
	unit: string | null;
	timesteps: readonly string[];
	// The series' length as held; undefined where the field has none.
	held: number | undefined;
	// What the field holds at every timestep while it has no series.
	fallback: ExtendedFloat | undefined;
	// A file already in hand, from a drop on the panel.
	file?: File;
	// Hands the fitted values and the file's name over instead of writing them to the draft.
	onTake?: (values: readonly ExtendedFloat[], from: string) => void;
	open: boolean;
	onOpenChange: (open: boolean) => void;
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

const defaultValues: LoadValues = {
	file: undefined,
	table: undefined,
	time: 0,
	value: 1,
	years: "calendar",
	between: "line",
	finer: "mean",
};

export function LoadSeriesDialog({
	open,
	onOpenChange,
	...props
}: LoadSeriesDialogProps) {
	const [wide, setWide] = useState(false);
	const [busy, setBusy] = useState(false);
	if (!open && wide) setWide(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !busy) onOpenChange(next);
			}}
		>
			<DialogContent
				className={wide ? "sm:max-w-180" : "sm:max-w-140"}
				showCloseButton={!busy}
			>
				<LoadSeriesContent
					{...props}
					open={open}
					onWide={setWide}
					onBusyChange={setBusy}
					onDone={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

function LoadSeriesContent({
	project,
	network,
	version,
	address,
	createId,
	unit,
	timesteps,
	held,
	fallback,
	file: initial,
	onTake,
	open,
	onWide,
	onBusyChange,
	onDone,
}: Omit<LoadSeriesDialogProps, "onOpenChange"> & {
	onWide: (wide: boolean) => void;
	onBusyChange: (busy: boolean) => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const { attribute, component } = address;
	const input = useRef<HTMLInputElement>(null);
	const scope = useRef<HTMLDivElement>(null);
	const over = useFileOverWindow();
	const axis = useMemo(() => readAxis(timesteps), [timesteps]);
	const record = useDraftRecord(project, network);

	const fileProblem = (file: File | undefined) => {
		if (file === undefined) return undefined;
		if (!file.name.toLowerCase().endsWith(".csv")) {
			return t`Choose a .csv file.`;
		}
		return file.size > MAX_BYTES
			? t`The file is over 50 MB, the most a load takes.`
			: undefined;
	};

	const form = useForm({
		defaultValues,
		onSubmit: async ({ value }) => {
			// The form counts as submitting before this runs, so the reset below skips a
			// move made in that gap; this catches it.
			if (readOn.current !== basis) return;
			const column = fittedColumn(value);
			if (column === undefined) return;
			if (onTake !== undefined) {
				onTake(column.values, value.file?.name ?? "");
				onDone();
				return;
			}
			const outcome = await loadSeries(
				project,
				network,
				version,
				address,
				column.values,
				timesteps,
				createId,
			);
			if (outcome === "stored") {
				track("series_edited", {
					via: "load_file",
					component_type: address.type,
					attribute,
					cells: column.values.length,
				});
				onDone();
				return;
			}
			setRefused({
				kind: "write",
				message:
					outcome === "changed"
						? t`The draft changed while the load waited, so it was not saved. Choose the file again.`
						: t`The load was not saved to your draft. Try again once the draft is up to date.`,
				at: form.state.values,
			});
		},
	});

	const fittedColumn = (state: LoadValues) => {
		const read = state.table !== undefined && "rows" in state.table;
		return read ? computed(state).good : undefined;
	};
	const computed = (state: LoadValues) => {
		const read =
			state.table !== undefined && "rows" in state.table
				? state.table
				: undefined;
		const positional =
			read === undefined ? undefined : byTimestep(read, axis.labels);
		const parsed = positional ?? read;
		const fit =
			parsed === undefined || parsed.columns < 2
				? undefined
				: fitTable(
						parsed,
						{
							time: positional === undefined ? state.time : 0,
							values: [positional === undefined ? state.value : 1],
						},
						axis,
						{ years: state.years, between: state.between, finer: state.finer },
					);
		const fitted = fit !== undefined && "columns" in fit ? fit : undefined;
		const column = fitted?.columns[0];
		const good =
			column !== undefined && "values" in column ? column : undefined;
		return { read, positional, parsed, fit, fitted, column, good };
	};

	const [refused, setRefused] = useState<{
		kind: "file" | "write";
		message: string;
		at: LoadValues;
	}>();
	const basis = useMemo(
		() => JSON.stringify([version, axisFingerprint(timesteps)]),
		[version, timesteps],
	);
	const readOn = useRef(basis);
	const submittingNow = useStore(form.store, (each) => each.isSubmitting);
	// Not while submitting: reset() clears isSubmitting, which would unlock the dialog
	// while its write is still pending.
	useEffect(() => {
		if (readOn.current === basis || submittingNow) return;
		readOn.current = basis;
		if (form.state.values.file === undefined) return;
		form.reset();
		setRefused({
			kind: "file",
			message: t`The network moved to another version or time axis, so the file was cleared. Choose it again.`,
			at: form.state.values,
		});
	}, [basis, submittingNow, form, t]);
	const load = (file: File | undefined) => {
		if (file === undefined || form.state.isSubmitting) return;
		setRefused(undefined);
		form.setFieldValue("years", defaultValues.years);
		form.setFieldValue("between", defaultValues.between);
		form.setFieldValue("finer", defaultValues.finer);
		form.setFieldValue("table", undefined);
		form.setFieldValue("file", file);
		if (fileProblem(file) !== undefined) return;
		void file.text().then(
			(text) => {
				if (form.getFieldValue("file") !== file) return;
				const table = readSeriesTable(text, axis);
				if ("rows" in table) {
					const time = timeColumnOf(table, axis);
					form.setFieldValue("time", time);
					form.setFieldValue("value", time === 0 ? 1 : 0);
				}
				form.setFieldValue("table", table);
			},
			() => {
				if (form.getFieldValue("file") === file) {
					form.setFieldValue("table", {
						problem: t`The file could not be read.`,
					});
				}
			},
		);
	};
	const latestLoad = useRef(load);
	useEffect(() => {
		latestLoad.current = load;
	});
	const started = useRef<File>(undefined);
	useEffect(() => {
		if (initial === undefined || started.current === initial) return;
		started.current = initial;
		latestLoad.current(initial);
	}, [initial]);

	useWindowDropHandler(
		open
			? {
					label: undefined,
					accept: [".csv"],
					modal: true,
					onDrop: (drop) => {
						const [only] = drop.files;
						if (
							drop.files.length !== 1 ||
							drop.entries.some((entry) => entry.isDirectory)
						)
							setRefused({
								kind: "file",
								message: t`Drop one .csv file at a time.`,
								at: form.state.values,
							});
						else load(only);
					},
				}
			: undefined,
	);
	usePastedText(scope, (text) => load(pastedFile(text)));

	const state = useStore(form.store, (each) => each.values);
	const { file, table, time, value } = state;
	const { read, positional, parsed, fit, fitted, column, good } =
		computed(state);
	const names = useMemo(() => {
		if (read === undefined) return [];
		const headers = tableHeaders(read, axis);
		return Array.from({ length: read.columns }, (_, index) => {
			const number = i18n.number(index + 1);
			const header = headers?.[index];
			return header ? t`Column ${number}: ${header}` : t`Column ${number}`;
		});
	}, [read, axis, i18n, t]);
	const exact =
		fitted !== undefined &&
		good !== undefined &&
		positional === undefined &&
		isExactFit(fitted, good);
	const noTimes = t`No time column, so values were read in timestep order.`;

	const problem = fileProblem(file);
	const tableProblem =
		table !== undefined && "problem" in table
			? table.problem
			: parsed !== undefined && parsed.columns < 2
				? t`The file needs a time column and a value column.`
				: undefined;
	const timeProblem =
		fit !== undefined && "problem" in fit ? fit.problem : undefined;
	const valueProblem =
		column !== undefined && "problem" in column ? column.problem : undefined;
	const shownProblem = problem ?? tableProblem;
	const pending = refused?.at === state ? refused : undefined;

	const wide = fitted !== undefined;
	useEffect(() => onWide(wide), [wide, onWide]);
	useEffect(() => {
		onBusyChange(submittingNow);
		return () => onBusyChange(false);
	}, [submittingNow, onBusyChange]);

	const touched = changedSeries(seriesPart(record)).some(
		(each) =>
			each.type === address.type &&
			each.attribute === attribute &&
			each.component === component,
	);
	const changes = changeCount(record) + (touched ? 0 : 1);

	const holding =
		held !== undefined
			? plural(held, {
					one: "A series of # value",
					other: "A series of # values",
				})
			: fallback === undefined
				? t`No series yet`
				: t`No series yet · ${shownNumber(i18n, Number(fallback))} at every timestep`;

	const template = () =>
		saveSeriesTemplate(component, attribute, unit, timesteps);

	const columnSelect = (
		label: string,
		chosen: number,
		columns: number[],
		message: string | undefined,
		onChange: (next: number) => void,
	) => (
		<ColumnSelect
			label={label}
			value={chosen}
			options={columns.map((index) => ({
				value: index,
				label: names[index] ?? "",
			}))}
			message={message}
			disabled={submittingNow}
			onChange={onChange}
		/>
	);

	const detail =
		read === undefined
			? undefined
			: t`${plural(read.rows.length - (tableHeaders(read, axis) === undefined ? 0 : 1), { one: "# row", other: "# rows" })} · ${plural(read.columns, { one: "# column", other: "# columns" })}`;

	return (
		<div ref={scope} className="grid min-w-0 gap-4">
			<DialogHeader>
				<DialogTitle>{t`Load ${attribute} for ${component}`}</DialogTitle>
				<DialogDescription>{holding}</DialogDescription>
			</DialogHeader>
			<input
				ref={input}
				type="file"
				accept=".csv"
				hidden
				onChange={(event) => {
					load(event.target.files?.[0]);
					event.target.value = "";
				}}
			/>
			<div className="grid gap-1.5">
				<span className="text-sm font-medium text-foreground-secondary">
					{t`File`}
				</span>
				{file !== undefined && shownProblem === undefined ? (
					<div className="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
						<FileUpIcon className="size-5 shrink-0 text-muted-foreground" />
						<span className="grid min-w-0">
							<span className="truncate font-medium">{file.name}</span>
							{detail !== undefined && (
								<span className="text-xs text-foreground-secondary">
									{detail}
								</span>
							)}
						</span>
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="ms-auto"
							disabled={submittingNow}
							onClick={() => input.current?.click()}
						>
							{t`Change`}
						</Button>
					</div>
				) : (
					<div
						className={cn(
							"flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-5 py-6 text-center text-foreground-secondary",
							over
								? "border-brand bg-brand/7 text-foreground"
								: "border-border-strong",
							shownProblem !== undefined && "border-destructive",
						)}
					>
						<FileUpIcon className="size-6" />
						{over ? (
							<span className="font-medium">
								{t`Drop anywhere on this dialog.`}
							</span>
						) : (
							<>
								<span>{t`Drop a .csv file of up to 50 MB here, or`}</span>
								<Button
									type="button"
									variant="outline"
									onClick={() => input.current?.click()}
								>
									{t`Choose a file`}
								</Button>
								<span className="text-xs text-foreground-faint">
									{t`A file dropped anywhere on the window comes here. Rows copied from a spreadsheet paste here too.`}
								</span>
							</>
						)}
					</div>
				)}
				{pending?.kind === "file" && (
					<p role="alert" className="m-0 text-sm text-destructive">
						{pending.message}
					</p>
				)}
				{shownProblem !== undefined && (
					<p role="alert" className="m-0 text-sm text-destructive">
						{shownProblem}
					</p>
				)}
			</div>
			{file === undefined && (
				<Button
					type="button"
					variant="link"
					className="justify-self-start px-0"
					onClick={template}
				>
					{t`Download CSV template`}
				</Button>
			)}
			{read !== undefined && read.columns >= 2 && (
				<div className="grid gap-3 sm:grid-cols-2">
					{columnSelect(
						t`Time column`,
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
					{columnSelect(
						t`Value column`,
						value,
						names.flatMap((_, index) => (index === time ? [] : [index])),
						valueProblem,
						(next) => form.setFieldValue("value", next),
					)}
				</div>
			)}
			{fitted !== undefined && good !== undefined && !exact && (
				<FitSection
					disabled={submittingNow}
					fit={fitted}
					notes={[
						...(positional === undefined ? [] : [noTimes]),
						...fitSummary(fitted, good),
					]}
					onYearsChange={(next) => form.setFieldValue("years", next)}
					onBetweenChange={(next) => form.setFieldValue("between", next)}
					onFinerChange={(next) => form.setFieldValue("finer", next)}
				/>
			)}
			{fitted !== undefined && good !== undefined && (
				<LoadedChart fit={fitted} column={good} unit={unit} />
			)}
			{pending?.kind === "write" && (
				<p role="alert" className="m-0 text-sm text-destructive">
					{pending.message}
				</p>
			)}
			<DialogFooter className="items-center">
				<span className="me-auto flex items-center gap-2 text-sm text-foreground-secondary">
					{onTake === undefined && t`Goes into your draft`}
					{onTake === undefined && (
						<span className="rounded-md bg-warning/18 px-2 py-0.5 text-xs font-semibold text-foreground">
							{plural(changes, { one: "# change", other: "# changes" })}
						</span>
					)}
				</span>
				<Button
					type="button"
					variant="ghost"
					size="lg"
					disabled={submittingNow}
					onClick={onDone}
				>
					{t`Cancel`}
				</Button>
				<Button
					type="button"
					size="lg"
					disabled={good === undefined || submittingNow}
					onClick={() => void form.handleSubmit()}
				>
					{onTake === undefined ? t`Load into draft` : t`Load into the form`}
				</Button>
			</DialogFooter>
		</div>
	);
}

function ColumnSelect({
	label,
	value,
	options,
	message,
	disabled,
	onChange,
}: {
	label: string;
	value: number;
	options: { value: number; label: string }[];
	message: string | undefined;
	disabled: boolean;
	onChange: (next: number) => void;
}) {
	const id = useId();
	const messageId = useId();
	return (
		<div className="grid gap-1">
			<Label htmlFor={id} className="text-xs text-foreground-secondary">
				{label}
			</Label>
			<Select
				disabled={disabled}
				value={String(value)}
				onValueChange={(next) => {
					if (next !== null) onChange(Number(next));
				}}
				items={options.map((each) => ({
					value: String(each.value),
					label: each.label,
				}))}
			>
				<SelectTrigger
					id={id}
					className="w-full"
					aria-invalid={message !== undefined}
					aria-describedby={message === undefined ? undefined : messageId}
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{options.map((each) => (
						<SelectItem key={each.value} value={String(each.value)}>
							{each.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{message !== undefined && (
				<p id={messageId} role="alert" className="m-0 text-sm text-destructive">
					{message}
				</p>
			)}
		</div>
	);
}

function LoadedChart({
	fit,
	column,
	unit,
}: {
	fit: Fit;
	column: FittedColumn;
	unit: string | null;
}) {
	const { t } = useLingui();
	const series = useMemo(
		() => [
			{
				label:
					fit.axis.kind === "dated"
						? t`Loaded, ${resolution(fit.axis.step)}`
						: t`Loaded`,
				saved: Float64Array.from(column.values, Number),
			},
		],
		[fit, column, t],
	);
	return (
		<SeriesChart
			title={t`The loaded series`}
			unit={unit}
			labels={fit.axis.labels}
			series={series}
			height={130}
		/>
	);
}
