import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	type RefObject,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	type Connector,
	everyProblem,
	isUnderADay,
	type LengthUnit,
	lengthProblem,
	lengthUnitsFor,
	limitProblem,
	MAX_LABELS_FILE_BYTES,
	MAX_TIMESTEPS,
	MINUTE_STEPS,
	monthEndDay,
	PRESETS,
	planAxis,
	STEP_CHOICES,
	type StepChoice,
	startProblem,
	UNITS,
	type Unit,
	untilProblem,
} from "@/features/networks/time-axis/timesteps";
import {
	type AxisMode,
	labelsFileProblem,
	type TimeAxisValue,
	timeAxisProblem,
} from "@/features/networks/time-axis/utils";
import { type CsvTable, isDateLike, parseCsv, readLabels } from "@/lib/csv";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

const ROW = "flex flex-wrap items-center gap-2";
const ROW_LABEL = "w-11 shrink-0 font-normal text-muted-foreground";
const CONTROL = "bg-card";

export function unitWord(unit: LengthUnit, count: number) {
	switch (unit) {
		case "minutes":
			return plural(count, { one: "minute", other: "minutes" });
		case "hours":
			return plural(count, { one: "hour", other: "hours" });
		case "days":
			return plural(count, { one: "day", other: "days" });
		case "weeks":
			return plural(count, { one: "week", other: "weeks" });
		case "months":
			return plural(count, { one: "month", other: "months" });
		case "years":
			return plural(count, { one: "year", other: "years" });
	}
}

function FieldError({ id, children }: { id: string; children?: string }) {
	return children === undefined ? null : (
		<span id={id} className="sr-only">
			{children}
		</span>
	);
}

export function Choice<T extends string>({
	value,
	items,
	onChange,
	className,
	...trigger
}: {
	value: T;
	items: readonly { value: T; label: string }[];
	onChange: (next: T) => void;
	className: string;
	id?: string;
	"aria-label"?: string;
}) {
	return (
		<Select
			value={value}
			items={items}
			onValueChange={(next: T | null) => {
				if (next !== null) onChange(next);
			}}
		>
			<SelectTrigger className={`${CONTROL} ${className}`} {...trigger}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{items.map((item) => (
					<SelectItem key={item.value} value={item.value}>
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

// A date end covers its whole day, so it gains 23:59, not 00:00, to keep that day.
function fitTimesOfDay(value: TimeAxisValue, next: Unit): TimeAxisValue {
	if (isUnderADay(value.unit) === isUnderADay(next)) return value;
	if (isUnderADay(next)) {
		return {
			...value,
			until: value.until === "" ? "" : `${value.until.slice(0, 10)}T23:59`,
		};
	}
	return {
		...value,
		start: value.start === "" ? "" : `${value.start.slice(0, 10)}T00:00`,
		until: value.until.slice(0, 10),
	};
}

function withUnit(value: TimeAxisValue, unit: Unit): TimeAxisValue {
	const fitted = fitTimesOfDay(value, unit);
	return {
		...fitted,
		unit,
		lengthUnit: lengthUnitsFor(unit).includes(fitted.lengthUnit)
			? fitted.lengthUnit
			: "days",
	};
}

function untilFrom(value: TimeAxisValue): string {
	const last = planAxis(value)?.last;
	if (last === undefined) {
		return isUnderADay(value.unit)
			? `${value.until.slice(0, 10)}T${value.until.slice(11) || "23:59"}`
			: value.until.slice(0, 10);
	}
	return isUnderADay(value.unit) ? last.replace(" ", "T") : last.slice(0, 10);
}

export function TimeAxisFields({
	value,
	onChange,
	onValidityChange,
}: {
	value: TimeAxisValue;
	onChange: (value: TimeAxisValue) => void;
	onValidityChange?: (isValid: boolean) => void;
}) {
	const { t } = useLingui();
	const id = useId();
	const latest = useRef(value);
	useLayoutEffect(() => {
		latest.current = value;
	}, [value]);
	const problem = timeAxisProblem(value);
	const isValid = problem === undefined;
	useEffect(() => {
		onValidityChange?.(isValid);
	}, [isValid, onValidityChange]);

	const set = (patch: Partial<TimeAxisValue>) =>
		onChange({ ...value, ...patch });
	const underADay = isUnderADay(value.unit);
	// Once timed, Starts stays timed, so clearing it does not drop the time of day.
	const [keepsTime, setKeepsTime] = useState(false);
	const startTimed =
		underADay ||
		keepsTime ||
		(value.start !== "" && !value.start.endsWith("T00:00"));
	if (startTimed && !underADay && !keepsTime) setKeepsTime(true);
	const limitError = limitProblem(value);
	const startError = startProblem(value);
	const lengthError = lengthProblem(value) ?? limitError;
	const untilError = untilProblem(value) ?? limitError;
	const everyError =
		value.unit === "minutes"
			? undefined
			: everyProblem(value.every, value.unit);
	const describedBy = (field: string, error: string | undefined) =>
		error === undefined ? undefined : `${id}-${field}-error`;
	const untilInput = (
		<>
			<Input
				id={`${id}-until`}
				aria-label={t`Until`}
				type={underADay ? "datetime-local" : "date"}
				className={`${CONTROL} ${underADay ? "w-44" : "w-40"}`}
				value={value.until}
				aria-invalid={untilError !== undefined}
				aria-describedby={describedBy("until", untilError)}
				onChange={(event) => set({ until: event.target.value })}
			/>
			<FieldError id={`${id}-until-error`}>{untilError}</FieldError>
		</>
	);
	const lengthItems = lengthUnitsFor(value.unit).map((unit) => ({
		value: unit,
		label: unitWord(unit, Number(value.length)),
	}));
	const stepLabel = (choice: StepChoice) => {
		switch (choice) {
			case "Hourly":
				return t`Hourly`;
			case "Daily":
				return t`Daily`;
			case "Weekly":
				return t`Weekly`;
			case "Monthly":
				return t`Monthly`;
			case "Quarterly":
				return t`Quarterly`;
			case "Yearly":
				return t`Yearly`;
			case "Custom":
				return t`Custom`;
		}
	};
	const modes: { mode: AxisMode; label: string }[] = [
		{ mode: "none", label: t`None` },
		{ mode: "define", label: t`Define` },
		{ mode: "csv", label: t`Upload CSV` },
	];

	return (
		<fieldset
			aria-labelledby={`${id}-title`}
			className="flex min-w-0 flex-col gap-3 rounded-xl bg-background p-4"
		>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<span id={`${id}-title`} className="text-sm font-medium">
					{t`Time axis`}
				</span>
				<ToggleGroup
					size="xs"
					value={[value.mode]}
					onValueChange={(next) => {
						const mode = next[0];
						if (mode === "none" || mode === "define" || mode === "csv")
							set({ mode });
					}}
				>
					{modes.map(({ mode, label }) => (
						<ToggleGroupItem key={mode} value={mode}>
							{label}
						</ToggleGroupItem>
					))}
				</ToggleGroup>
			</div>
			{value.mode === "none" ? (
				<p className="text-sm text-muted-foreground">
					{t`No time axis for now. You can add one later.`}
				</p>
			) : value.mode === "csv" ? (
				<CsvLabels
					value={value}
					latest={latest}
					onChange={onChange}
					errorId={`${id}-csv-error`}
				/>
			) : (
				<>
					<div className={ROW}>
						<Label htmlFor={`${id}-start`} className={ROW_LABEL}>
							{t`Starts`}
						</Label>
						<Input
							id={`${id}-start`}
							type={startTimed ? "datetime-local" : "date"}
							className={`${CONTROL} ${startTimed ? "w-44" : "w-40"}`}
							value={startTimed ? value.start : value.start.slice(0, 10)}
							aria-invalid={startError !== undefined}
							aria-describedby={describedBy("start", startError)}
							onChange={(event) =>
								set({
									start:
										startTimed || event.target.value === ""
											? event.target.value
											: `${event.target.value}T00:00`,
								})
							}
						/>
						<FieldError id={`${id}-start-error`}>{startError}</FieldError>
						<Choice<Connector>
							aria-label={t`End`}
							className="w-16.5 gap-1 px-2"
							value={value.connector}
							items={[
								{ value: "for", label: t`for` },
								{ value: "until", label: t`until` },
							]}
							onChange={(connector) =>
								connector === "until"
									? set({ connector, until: untilFrom(value) })
									: set({ connector })
							}
						/>
						{value.connector === "for" ? (
							<>
								<Input
									aria-label={t`Length`}
									inputMode="numeric"
									className={`${CONTROL} w-14 text-center`}
									value={value.length}
									aria-invalid={lengthError !== undefined}
									aria-describedby={describedBy("length", lengthError)}
									onChange={(event) =>
										set({ length: event.target.value.trim() })
									}
								/>
								<FieldError id={`${id}-length-error`}>{lengthError}</FieldError>
								<Choice<LengthUnit>
									key={value.unit}
									aria-label={t`Length unit`}
									className="w-24"
									value={value.lengthUnit}
									items={lengthItems}
									onChange={(lengthUnit) => set({ lengthUnit })}
								/>
							</>
						) : (
							untilInput
						)}
					</div>
					<div className={ROW}>
						<Label htmlFor={`${id}-step`} className={ROW_LABEL}>
							{t`Step`}
						</Label>
						<Choice<StepChoice>
							id={`${id}-step`}
							className="w-38"
							value={value.preset}
							items={STEP_CHOICES.map((choice) => ({
								value: choice,
								label: stepLabel(choice),
							}))}
							onChange={(choice) =>
								choice === "Custom"
									? set({ preset: choice })
									: onChange({
											...withUnit(value, PRESETS[choice].unit),
											every: PRESETS[choice].every,
											preset: choice,
										})
							}
						/>
						{value.preset === "Custom" && (
							<>
								<span className="text-sm text-muted-foreground">{t`every`}</span>
								{value.unit === "minutes" ? (
									<Choice
										aria-label={t`Every`}
										className="w-18"
										value={value.every}
										items={MINUTE_STEPS.map((step) => ({
											value: step,
											label: step,
										}))}
										onChange={(every) => set({ every })}
									/>
								) : (
									<Input
										aria-label={t`Every`}
										inputMode="numeric"
										className={`${CONTROL} w-14 text-center`}
										value={value.every}
										aria-invalid={everyError !== undefined}
										aria-describedby={describedBy("every", everyError)}
										onChange={(event) =>
											set({ every: event.target.value.trim() })
										}
									/>
								)}
								<FieldError id={`${id}-every-error`}>{everyError}</FieldError>
								<Choice<Unit>
									aria-label={t`Every unit`}
									className="w-28"
									value={value.unit}
									items={UNITS.map((unit) => ({
										value: unit,
										label: unitWord(unit, Number(value.every)),
									}))}
									onChange={(unit) =>
										onChange({
											...withUnit(value, unit),
											every:
												unit === "minutes" &&
												everyProblem(value.every, unit) !== undefined
													? "15"
													: value.every,
										})
									}
								/>
							</>
						)}
					</div>
					<AxisSummary value={value} problem={problem} />
				</>
			)}
		</fieldset>
	);
}

function AxisSummary({
	value,
	problem,
}: {
	value: TimeAxisValue;
	problem: string | undefined;
}) {
	const { t, i18n } = useLingui();
	const plan = planAxis(value);
	const day = monthEndDay(value);
	const limit = i18n.number(MAX_TIMESTEPS);
	const steps = plan && plural(plan.count, { one: "# step", other: "# steps" });
	return (
		<div role="status" className="flex flex-col gap-0.5 text-sm tabular-nums">
			{plan?.isOverLimit ? (
				<span className="text-destructive">
					<span className="font-medium">{steps}</span> ·{" "}
					{t`over the ${limit} limit`}
				</span>
			) : problem !== undefined ? (
				<span className="text-destructive">{problem}</span>
			) : (
				plan && (
					<>
						<span>
							<span className="font-medium">{steps}</span>{" "}
							<span className="text-muted-foreground">
								·{" "}
								{plan.count === 1
									? plan.first
									: t`${plan.first} to ${plan.last}`}
							</span>
						</span>
						{day !== undefined && (
							<span className="text-xs text-muted-foreground">
								{t`Months without day ${day} use their last day.`}
							</span>
						)}
					</>
				)
			)}
		</div>
	);
}

const PREVIEW_EDGE = 3;

function columnName(table: CsvTable, index: number, fallback: string) {
	const first = table.rows[0]?.cells[index]?.trim() ?? "";
	return first === "" || isDateLike(first) ? fallback : first;
}

function CsvLabels({
	value,
	latest,
	onChange,
	errorId,
}: {
	value: TimeAxisValue;
	latest: RefObject<TimeAxisValue>;
	onChange: (value: TimeAxisValue) => void;
	errorId: string;
}) {
	const { t, i18n } = useLingui();
	const id = useId();
	const input = useRef<HTMLInputElement>(null);
	const { file, table, column, labels } = value;
	const problem = file !== undefined ? labelsFileProblem(value) : undefined;
	const shownProblem = labels !== undefined ? problem : undefined;

	const takeFile = (next: File | undefined) => {
		const cleared = {
			...value,
			file: next,
			table: undefined,
			column: 0,
			labels: undefined,
		};
		onChange(cleared);
		if (next !== undefined && next.size > MAX_LABELS_FILE_BYTES) {
			const megabytes = i18n.number(MAX_LABELS_FILE_BYTES / 1024 / 1024);
			onChange({
				...cleared,
				labels: {
					problem: t`The file is over ${megabytes} MB; at most ${i18n.number(MAX_TIMESTEPS)} rows.`,
				},
			});
			return;
		}
		const settle = (read: Pick<TimeAxisValue, "table" | "labels">) => {
			if (latest.current.file === next)
				onChange({ ...latest.current, ...read });
		};
		void next?.text().then(
			(text) => {
				const read = parseCsv(text);
				settle({
					table: "problem" in read ? undefined : read,
					labels: "problem" in read ? read : readLabels(read, 0),
				});
			},
			() =>
				settle({
					table: undefined,
					labels: { problem: t`The file could not be read.` },
				}),
		);
	};

	return (
		<>
			<div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-3.5 py-2.5">
				<span className="grid min-w-0">
					<span
						className={`truncate text-sm ${file ? "font-medium" : "text-muted-foreground"}`}
					>
						{file ? file.name : t`Timestep labels`}
					</span>
					<span className="text-xs text-muted-foreground">
						{t`Up to ${i18n.number(MAX_TIMESTEPS)} rows`}
					</span>
				</span>
				<Button
					type="button"
					variant="outline"
					size="sm"
					aria-invalid={shownProblem !== undefined}
					aria-describedby={shownProblem !== undefined ? errorId : undefined}
					onClick={() => input.current?.click()}
				>
					{file ? t`Change` : t`Choose CSV`}
				</Button>
				<input
					ref={input}
					hidden
					type="file"
					accept=".csv,text/csv"
					aria-label={t`Timestep labels file`}
					onChange={(event) => {
						const next = event.target.files?.[0];
						event.target.value = "";
						if (next !== undefined) takeFile(next);
					}}
				/>
			</div>
			{table !== undefined && table.columns > 1 && (
				<div className="grid gap-1.5">
					<Label htmlFor={`${id}-column`}>{t`Column`}</Label>
					<Choice<string>
						id={`${id}-column`}
						className="w-full"
						value={String(column)}
						items={Array.from({ length: table.columns }, (_, index) => ({
							value: String(index),
							label: columnName(
								table,
								index,
								t`Column ${i18n.number(index + 1)}`,
							),
						}))}
						onChange={(next) =>
							onChange({
								...value,
								column: Number(next),
								labels: readLabels(table, Number(next)),
							})
						}
					/>
				</div>
			)}
			<div role="status" className="text-sm tabular-nums">
				{shownProblem !== undefined ? (
					<span id={errorId} className="text-destructive">
						{shownProblem}
					</span>
				) : (
					labels !== undefined &&
					"labels" in labels && (
						<>
							<span className="font-medium">
								{plural(labels.labels.length, {
									one: "# step",
									other: "# steps",
								})}
							</span>{" "}
							<span className="text-muted-foreground">
								·{" "}
								{labels.header === undefined
									? t`no header`
									: t`header “${labels.header}” skipped`}{" "}
								· {t`no repeats`}
							</span>
						</>
					)
				)}
			</div>
			{table !== undefined && table.rows.length > 0 && (
				<RowsPreview table={table} column={column} />
			)}
		</>
	);
}

function RowsPreview({ table, column }: { table: CsvTable; column: number }) {
	const { i18n } = useLingui();
	const total = table.rows.length;
	const skipped = total - 2 * PREVIEW_EDGE;
	const head = skipped > 0 ? table.rows.slice(0, PREVIEW_EDGE) : table.rows;
	const tail = skipped > 0 ? table.rows.slice(-PREVIEW_EDGE) : [];
	const columnNumbers = Array.from({ length: table.columns }, (_, i) => i);
	const previewRow = ({ row, cells }: CsvTable["rows"][number]) => (
		<tr key={row} className="border-b last:border-b-0">
			<td className="w-10 px-2.5 py-1 text-end text-muted-foreground">
				{i18n.number(row)}
			</td>
			{columnNumbers.map((number) => (
				<td
					key={number}
					className={`px-2.5 py-1 whitespace-nowrap ${number === column ? "font-medium" : "text-muted-foreground"}`}
				>
					{cells[number] ?? ""}
				</td>
			))}
		</tr>
	);
	return (
		<div className="overflow-hidden rounded-lg border bg-card">
			<ScrollArea orientation="horizontal">
				<table className="w-max min-w-full text-xs tabular-nums">
					<tbody>
						{head.map(previewRow)}
						{skipped > 0 && (
							<tr className="border-b">
								<td
									colSpan={table.columns + 1}
									className="px-2.5 py-1 text-muted-foreground"
								>
									{plural(skipped, {
										one: "⋯ # more row",
										other: "⋯ # more rows",
									})}
								</td>
							</tr>
						)}
						{tail.map(previewRow)}
					</tbody>
				</table>
			</ScrollArea>
		</div>
	);
}
