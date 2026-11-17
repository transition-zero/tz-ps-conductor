import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
	type RefObject,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
} from "react";
import {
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

function Choice<T extends string>({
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
	const isValid = timeAxisProblem(value) === undefined;
	useEffect(() => {
		onValidityChange?.(isValid);
	}, [isValid, onValidityChange]);

	const set = (patch: Partial<TimeAxisValue>) =>
		onChange({ ...value, ...patch });
	const underADay = isUnderADay(value.unit);
	const errorId = `${id}-error`;
	const problem = timeAxisProblem(value);
	const isOverLimit = planAxis(value)?.isOverLimit === true;
	const describedBy = (own: string | undefined) =>
		own !== undefined && (own === problem || isOverLimit) ? errorId : undefined;
	const untilInput = (
		<Input
			id={`${id}-until`}
			type={underADay ? "datetime-local" : "date"}
			className={`${CONTROL} ${underADay ? "w-46" : "w-40"}`}
			value={value.until}
			aria-invalid={
				untilProblem(value) !== undefined || limitProblem(value) !== undefined
			}
			aria-describedby={describedBy(untilProblem(value) ?? limitProblem(value))}
			onChange={(event) => set({ until: event.target.value })}
		/>
	);
	const lengthItems = [
		...lengthUnitsFor(value.unit).map((unit) => ({
			value: unit,
			label: lengthLabel(unit, value.length === "1"),
		})),
		{ value: "until" as const, label: t`until a date` },
	];
	function lengthLabel(unit: LengthUnit, one: boolean) {
		switch (unit) {
			case "minutes":
				return one ? t`minute` : t`minutes`;
			case "hours":
				return one ? t`hour` : t`hours`;
			case "days":
				return one ? t`day` : t`days`;
			case "weeks":
				return one ? t`week` : t`weeks`;
			case "months":
				return one ? t`month` : t`months`;
			case "years":
				return one ? t`year` : t`years`;
		}
	}
	const unitLabel = (unit: Unit) => lengthLabel(unit, false);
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
					errorId={errorId}
				/>
			) : (
				<>
					<div className={ROW}>
						<Label htmlFor={`${id}-start`} className={ROW_LABEL}>
							{t`Starts`}
						</Label>
						<Input
							id={`${id}-start`}
							type={underADay ? "datetime-local" : "date"}
							className={`${CONTROL} ${underADay ? "w-46" : "w-40"}`}
							value={underADay ? value.start : value.start.slice(0, 10)}
							aria-invalid={startProblem(value) !== undefined}
							aria-describedby={describedBy(startProblem(value))}
							onChange={(event) =>
								set({
									start:
										underADay || event.target.value === ""
											? event.target.value
											: `${event.target.value}T00:00`,
								})
							}
						/>
						{value.connector === "for" && (
							<>
								<span className="text-sm text-muted-foreground">{t`for`}</span>
								<Input
									aria-label={t`Length`}
									inputMode="numeric"
									className={`${CONTROL} w-14 text-center`}
									value={value.length}
									aria-invalid={
										lengthProblem(value) !== undefined ||
										limitProblem(value) !== undefined
									}
									aria-describedby={describedBy(
										lengthProblem(value) ?? limitProblem(value),
									)}
									onChange={(event) =>
										set({ length: event.target.value.trim() })
									}
								/>
								<Choice<LengthUnit | "until">
									key={value.unit}
									aria-label={t`Length unit`}
									className="w-26"
									value={value.lengthUnit}
									items={lengthItems}
									onChange={(next) =>
										next === "until"
											? set({ connector: "until", until: untilFrom(value) })
											: set({ lengthUnit: next })
									}
								/>
							</>
						)}
					</div>
					{value.connector === "until" && (
						<div className={ROW}>
							<Label htmlFor={`${id}-until`} className={ROW_LABEL}>
								{t`Until`}
							</Label>
							{untilInput}
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className="text-muted-foreground"
								onClick={() => set({ connector: "for" })}
							>
								{t`Use a length`}
							</Button>
						</div>
					)}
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
										aria-invalid={
											everyProblem(value.every, value.unit) !== undefined
										}
										aria-describedby={describedBy(
											everyProblem(value.every, value.unit),
										)}
										onChange={(event) =>
											set({ every: event.target.value.trim() })
										}
									/>
								)}
								<Choice<Unit>
									aria-label={t`Every unit`}
									className="w-28"
									value={value.unit}
									items={UNITS.map((unit) => ({
										value: unit,
										label: unitLabel(unit),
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
					<AxisSummary value={value} errorId={errorId} />
				</>
			)}
		</fieldset>
	);
}

function AxisSummary({
	value,
	errorId,
}: {
	value: TimeAxisValue;
	errorId: string;
}) {
	const { t, i18n } = useLingui();
	const plan = planAxis(value);
	const problem = timeAxisProblem(value);
	const day = monthEndDay(value);
	const limit = i18n.number(MAX_TIMESTEPS);
	const steps = plan && plural(plan.count, { one: "# step", other: "# steps" });
	return (
		<div role="status" className="flex flex-col gap-0.5 text-sm tabular-nums">
			{plan?.isOverLimit ? (
				<span id={errorId} className="text-destructive">
					<span className="font-medium">{steps}</span> ·{" "}
					{t`over the ${limit} limit`}
				</span>
			) : problem !== undefined ? (
				<span id={errorId} className="text-destructive">
					{problem}
				</span>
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

const PREVIEW_ROWS = 8;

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
	const { t, i18n } = useLingui();
	const shown = table.rows.slice(0, PREVIEW_ROWS);
	const total = table.rows.length;
	const columnNumbers = Array.from({ length: table.columns }, (_, i) => i);
	return (
		<div className="overflow-hidden rounded-lg border bg-card">
			<ScrollArea orientation="horizontal">
				<table className="w-max min-w-full text-xs tabular-nums">
					<tbody>
						{shown.map(({ row, cells }) => (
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
						))}
					</tbody>
				</table>
			</ScrollArea>
			{total > PREVIEW_ROWS && (
				<p className="border-t px-2.5 py-1 text-xs text-muted-foreground">
					{t`First ${i18n.number(PREVIEW_ROWS)} of ${i18n.number(total)} rows`}
				</p>
			)}
		</div>
	);
}
