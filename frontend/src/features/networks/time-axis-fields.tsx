import { CheckCircleIcon } from "@phosphor-icons/react";
import { useId } from "react";
import { withFieldGroup } from "#/features/forms/app-form";
import { FieldControl } from "#/features/forms/field-message";
import { shownError } from "#/features/forms/refusal";
import { ColumnPicker } from "#/features/series/column-picker";
import {
	type CsvTable,
	type LabelsRead,
	parseCsv,
	readLabels,
} from "#/features/series/csv";
import { formatCount, plural } from "#/lib/format-number";
import { Field, FieldLabel, FieldSet } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { SectionLabel } from "#/ui/components/page-header";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { Tabs, TabsList, TabsTrigger } from "#/ui/components/tabs";
import {
	type AxisSpan,
	type Connector,
	defaultSpan,
	everyProblem,
	generateTimesteps,
	isUnderADay,
	type LengthUnit,
	labelsProblem,
	lengthProblem,
	lengthUnitsFor,
	limitProblem,
	MAX_TIMESTEPS,
	MINUTE_STEPS,
	monthEndDay,
	PRESETS,
	planAxis,
	STEP_CHOICES,
	type StepChoice,
	startProblem,
	stepChoiceOf,
	timestepLabel,
	UNITS,
	type Unit,
	untilProblem,
} from "./timesteps";

export type AxisMode = "none" | "define" | "csv";

export interface TimeAxisValues extends AxisSpan {
	mode: AxisMode;
	file: File | undefined;
	table: CsvTable | undefined;
	column: number;
	labels: LabelsRead | undefined;
	preset: StepChoice;
}

export function defaultTimeAxis(
	mode: AxisMode,
	span: AxisSpan = defaultSpan(),
): TimeAxisValues {
	return {
		mode,
		...span,
		preset: stepChoiceOf(span.every, span.unit),
		file: undefined,
		table: undefined,
		column: 0,
		labels: undefined,
	};
}

/** The labels to send, or undefined for no time axis. */
export function timeAxisTimesteps(
	values: TimeAxisValues,
): string[] | undefined {
	if (values.mode === "define") {
		return generateTimesteps(values);
	}
	if (values.mode === "csv" && values.labels !== undefined) {
		return "labels" in values.labels ? values.labels.labels : undefined;
	}
	return undefined;
}

function labelsFileProblem(
	file: File | undefined,
	labels: LabelsRead | undefined,
): string | undefined {
	if (file === undefined) {
		return "Choose a CSV file of timestep labels.";
	}
	if (labels === undefined) {
		return "Reading the file.";
	}
	return "problem" in labels ? labels.problem : labelsProblem(labels.labels);
}

const CONNECTOR_ITEMS: { value: Connector; label: string }[] = [
	{ value: "for", label: "for" },
	{ value: "until", label: "until" },
];

const STEP_ITEMS = STEP_CHOICES.map((choice) => ({
	value: choice,
	label: choice,
}));

const UNIT_ITEMS = UNITS.map((unit) => ({ value: unit, label: unit }));

const MINUTE_ITEMS = MINUTE_STEPS.map((step) => ({ value: step, label: step }));

function lengthItems(length: string, step: Unit) {
	return lengthUnitsFor(step).map((unit) => ({
		value: unit,
		label: length === "1" ? unit.replace(/s$/, "") : unit,
	}));
}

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
	"aria-invalid"?: boolean;
	"aria-describedby"?: string;
}) {
	return (
		<Select
			value={value}
			onValueChange={(next: T | null) => {
				if (next !== null) {
					onChange(next);
				}
			}}
			items={items}
		>
			<SelectTrigger className={`bg-background ${className}`} {...trigger}>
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

const PREVIEWED = 3;

export function Mono({ children }: { children: string }) {
	return (
		<span className="whitespace-nowrap font-mono text-[0.8rem]">
			{children}
		</span>
	);
}

function LabelsPreview({
	labels,
	header,
}: {
	labels: readonly string[];
	header: string | undefined;
}) {
	const lists: [string, number][] = [
		["First", 0],
		["Last", Math.max(0, labels.length - PREVIEWED)],
	];
	return (
		<div className="flex flex-col gap-2">
			<p role="status" className="flex items-center gap-1.5 text-sm">
				<CheckCircleIcon className="size-4 text-success" weight="fill" />
				<span className="font-medium">{plural(labels.length, "timestep")}</span>{" "}
				<span className="text-muted-foreground">
					{header === undefined
						? "· no header"
						: `· header “${header}” skipped`}{" "}
					· no repeats
				</span>
			</p>
			<div className="grid grid-cols-2 gap-3">
				{lists.map(([name, from]) => (
					<div key={name} className="rounded-lg border bg-background px-3 py-2">
						<SectionLabel className="mb-1" render={<p />}>
							{name}
						</SectionLabel>
						<ol aria-label={name} className="font-mono text-[0.8rem]">
							{labels.slice(from, from + PREVIEWED).map((label, index) => (
								<li key={label} className="flex gap-3">
									<span className="w-12 shrink-0 text-end text-muted-foreground">
										{formatCount(from + index + 1)}
									</span>
									<span className="truncate">{timestepLabel(label)}</span>
								</li>
							))}
						</ol>
					</div>
				))}
			</div>
		</div>
	);
}

const ROW = "flex flex-wrap items-center gap-2";
const ROW_LABEL = "w-11 shrink-0 font-normal text-muted-foreground";

export const TimeAxisFields = withFieldGroup({
	defaultValues: defaultTimeAxis("none"),
	props: {
		idPrefix: "time-axis",
		offerNone: true,
		refusal: undefined as string | undefined,
		onEdit: () => {},
	},
	render: function TimeAxisFieldsRender({
		group,
		idPrefix,
		offerNone,
		refusal,
		onEdit,
	}) {
		const titleId = useId();
		const inMode = (mode: AxisMode) => group.getFieldValue("mode") === mode;
		const values = () => group.state.values;
		// A date end covers its whole day, so it gains 23:59, not 00:00, to keep that day.
		const fitTimesOfDay = (next: Unit) => {
			const { start, until, unit } = values();
			if (isUnderADay(unit) === isUnderADay(next)) {
				return;
			}
			if (isUnderADay(next)) {
				if (until !== "") {
					group.setFieldValue("until", `${until}T23:59`);
				}
				return;
			}
			if (start !== "") {
				group.setFieldValue("start", `${start.slice(0, 10)}T00:00`);
			}
			if (until !== "") {
				group.setFieldValue("until", until.slice(0, 10));
			}
		};
		const fitLengthUnit = (step: Unit) => {
			if (!lengthUnitsFor(step).includes(values().lengthUnit)) {
				group.setFieldValue("lengthUnit", "days");
			}
		};
		const touch = (name: "length" | "until" | "every") =>
			group.setFieldMeta(name, (meta) => ({ ...meta, isTouched: true }));

		return (
			<FieldSet
				aria-labelledby={titleId}
				className="min-w-0 gap-3 rounded-xl bg-muted p-4"
			>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<span id={titleId} className="font-medium text-sm">
						Time axis
					</span>
					<group.Field name="mode">
						{(field) => (
							<Tabs
								value={field.state.value}
								onValueChange={(next: AxisMode) => {
									onEdit();
									field.handleChange(next);
								}}
							>
								<TabsList className="bg-foreground/5">
									{offerNone && <TabsTrigger value="none">None</TabsTrigger>}
									<TabsTrigger value="define">Define</TabsTrigger>
									<TabsTrigger value="csv">Upload CSV</TabsTrigger>
								</TabsList>
							</Tabs>
						)}
					</group.Field>
				</div>
				<group.Subscribe selector={(state) => state.values.mode}>
					{(mode) =>
						mode === "none" ? (
							<p className="text-muted-foreground text-sm">
								No time axis for now. You can add one later.
							</p>
						) : mode === "define" ? (
							<>
								<div className={ROW}>
									<FieldLabel
										htmlFor={`${idPrefix}-start`}
										className={ROW_LABEL}
									>
										Starts
									</FieldLabel>
									<group.Field
										name="start"
										validators={{
											onChange: () =>
												inMode("define") ? startProblem(values()) : undefined,
										}}
									>
										{(field) => (
											<group.Subscribe selector={(state) => state.values.unit}>
												{(unit) => (
													<FieldControl
														error={shownError(refusal, field.state.meta)}
													>
														{isUnderADay(unit) ? (
															<Input
																id={`${idPrefix}-start`}
																type="datetime-local"
																className="w-46 bg-background"
																value={field.state.value}
																onBlur={field.handleBlur}
																onChange={(event) => {
																	onEdit();
																	field.handleChange(event.target.value);
																}}
															/>
														) : (
															<Input
																id={`${idPrefix}-start`}
																type="date"
																className="w-40 bg-background"
																value={field.state.value.slice(0, 10)}
																onBlur={field.handleBlur}
																onChange={(event) => {
																	onEdit();
																	field.handleChange(
																		event.target.value === ""
																			? ""
																			: `${event.target.value}T00:00`,
																	);
																}}
															/>
														)}
													</FieldControl>
												)}
											</group.Subscribe>
										)}
									</group.Field>
									<group.Field name="connector">
										{(field) => (
											<Choice<Connector>
												aria-label="A length or an end date"
												className="w-19"
												value={field.state.value}
												items={CONNECTOR_ITEMS}
												onChange={(next) => {
													onEdit();
													field.handleChange(next);
												}}
											/>
										)}
									</group.Field>
									<group.Subscribe selector={(state) => state.values.connector}>
										{(connector) =>
											connector === "for" ? (
												<>
													<group.Field
														name="length"
														validators={{
															onChangeListenTo: [
																"start",
																"every",
																"unit",
																"lengthUnit",
																"connector",
															],
															onChange: () =>
																inMode("define")
																	? (lengthProblem(values()) ??
																		limitProblem(values()))
																	: undefined,
														}}
													>
														{(field) => (
															<FieldControl
																error={shownError(undefined, field.state.meta)}
															>
																<Input
																	aria-label="Length"
																	inputMode="numeric"
																	className="w-14 bg-background text-center"
																	value={field.state.value}
																	onBlur={field.handleBlur}
																	onChange={(event) => {
																		onEdit();
																		field.handleChange(
																			event.target.value.trim(),
																		);
																	}}
																/>
															</FieldControl>
														)}
													</group.Field>
													<group.Field name="lengthUnit">
														{(field) => (
															<group.Subscribe
																selector={(state) =>
																	[
																		state.values.length,
																		state.values.unit,
																	] as const
																}
															>
																{([length, unit]) => (
																	// Keyed so the select remounts: it resets to its first
																	// item when its value leaves the list.
																	<Choice<LengthUnit>
																		key={unit}
																		aria-label="Length unit"
																		className="w-24"
																		value={field.state.value}
																		items={lengthItems(length, unit)}
																		onChange={(next) => {
																			onEdit();
																			touch("length");
																			field.handleChange(next);
																		}}
																	/>
																)}
															</group.Subscribe>
														)}
													</group.Field>
												</>
											) : (
												<group.Field
													name="until"
													validators={{
														onChangeListenTo: [
															"start",
															"every",
															"unit",
															"connector",
														],
														onChange: () =>
															inMode("define")
																? (untilProblem(values()) ??
																	limitProblem(values()))
																: undefined,
													}}
												>
													{(field) => (
														<group.Subscribe
															selector={(state) => state.values.unit}
														>
															{(unit) => (
																<FieldControl
																	error={shownError(
																		undefined,
																		field.state.meta,
																	)}
																>
																	<Input
																		aria-label="End date"
																		type={
																			isUnderADay(unit)
																				? "datetime-local"
																				: "date"
																		}
																		className={
																			isUnderADay(unit)
																				? "w-46 bg-background"
																				: "w-40 bg-background"
																		}
																		value={field.state.value}
																		onBlur={field.handleBlur}
																		onChange={(event) => {
																			onEdit();
																			field.handleChange(event.target.value);
																		}}
																	/>
																</FieldControl>
															)}
														</group.Subscribe>
													)}
												</group.Field>
											)
										}
									</group.Subscribe>
								</div>
								<group.Subscribe
									selector={(state) =>
										[state.values.preset, state.values.unit] as const
									}
								>
									{([preset, unit]) => (
										<div className={ROW}>
											<FieldLabel
												htmlFor={`${idPrefix}-step`}
												className={ROW_LABEL}
											>
												Step
											</FieldLabel>
											<Choice<StepChoice>
												id={`${idPrefix}-step`}
												className="w-38"
												value={preset}
												items={STEP_ITEMS}
												onChange={(choice) => {
													onEdit();
													if (choice !== "Custom") {
														fitTimesOfDay(PRESETS[choice].unit);
														fitLengthUnit(PRESETS[choice].unit);
														group.setFieldValue("unit", PRESETS[choice].unit);
														group.setFieldValue("every", PRESETS[choice].every);
													}
													group.setFieldValue("preset", choice);
												}}
											/>
											{preset === "Custom" && (
												<>
													<span className="text-muted-foreground text-sm">
														every
													</span>
													<group.Field
														name="every"
														validators={{
															onChangeListenTo: ["unit"],
															onChange: ({ value }) =>
																inMode("define")
																	? everyProblem(
																			value,
																			group.getFieldValue("unit"),
																		)
																	: undefined,
														}}
													>
														{(field) =>
															unit === "minutes" ? (
																<Choice
																	aria-label="Every"
																	className="w-18"
																	value={field.state.value}
																	items={MINUTE_ITEMS}
																	onChange={(next) => {
																		onEdit();
																		field.handleChange(next);
																	}}
																/>
															) : (
																<FieldControl
																	error={shownError(
																		undefined,
																		field.state.meta,
																	)}
																>
																	<Input
																		aria-label="Every"
																		inputMode="numeric"
																		className="w-14 bg-background text-center"
																		value={field.state.value}
																		onBlur={field.handleBlur}
																		onChange={(event) => {
																			onEdit();
																			field.handleChange(
																				event.target.value.trim(),
																			);
																		}}
																	/>
																</FieldControl>
															)
														}
													</group.Field>
													<group.Field name="unit">
														{(field) => (
															<Choice<Unit>
																aria-label="Every unit"
																className="w-28"
																value={field.state.value}
																items={UNIT_ITEMS}
																onChange={(next) => {
																	onEdit();
																	touch("every");
																	fitTimesOfDay(next);
																	if (
																		next === "minutes" &&
																		everyProblem(
																			group.getFieldValue("every"),
																			next,
																		) !== undefined
																	) {
																		group.setFieldValue("every", "15");
																	}
																	fitLengthUnit(next);
																	field.handleChange(next);
																}}
															/>
														)}
													</group.Field>
												</>
											)}
										</div>
									)}
								</group.Subscribe>
								<group.Subscribe selector={(state) => state.values}>
									{(current) => <AxisSummary span={current} />}
								</group.Subscribe>
							</>
						) : (
							<group.Field
								name="file"
								validators={{
									onChange: ({ value }) =>
										inMode("csv") && value === undefined
											? "Choose a CSV file of timestep labels."
											: undefined,
								}}
							>
								{(fileField) => (
									<group.Field
										name="labels"
										validators={{
											onChangeListenTo: ["file"],
											onChange: ({ value }) =>
												inMode("csv") &&
												group.getFieldValue("file") !== undefined
													? labelsFileProblem(
															group.getFieldValue("file"),
															value,
														)
													: undefined,
										}}
									>
										{(labelsField) => {
											const message =
												refusal ??
												shownError(undefined, fileField.state.meta) ??
												shownError(undefined, labelsField.state.meta);
											const read = labelsField.state.value;
											return (
												<>
													<Field data-invalid={message !== undefined}>
														<div className="flex items-baseline justify-between gap-2">
															<FieldLabel htmlFor={`${idPrefix}-labels`}>
																Timestep labels
															</FieldLabel>
															<span className="text-muted-foreground text-xs">
																Up to {formatCount(MAX_TIMESTEPS)} rows
															</span>
														</div>
														<FieldControl error={message}>
															<Input
																id={`${idPrefix}-labels`}
																type="file"
																accept=".csv,text/csv"
																className="bg-background"
																onBlur={fileField.handleBlur}
																onChange={(event) => {
																	onEdit();
																	const file = event.target.files?.[0];
																	fileField.handleChange(file);
																	group.setFieldValue("table", undefined);
																	group.setFieldValue("column", 0);
																	labelsField.handleChange(undefined);
																	void file?.text().then((text) => {
																		if (group.getFieldValue("file") !== file) {
																			return;
																		}
																		const table = parseCsv(text);
																		group.setFieldValue(
																			"table",
																			"problem" in table ? undefined : table,
																		);
																		labelsField.handleChange(
																			"problem" in table
																				? table
																				: readLabels(table, 0),
																		);
																	});
																}}
															/>
														</FieldControl>
													</Field>
													<group.Subscribe
														selector={(state) =>
															[state.values.table, state.values.column] as const
														}
													>
														{([table, column]) =>
															table !== undefined &&
															table.columns > 1 && (
																<ColumnPicker
																	table={table}
																	roles={new Map([[column, "Timestep"]])}
																	onPick={(next) => {
																		onEdit();
																		group.setFieldValue("column", next);
																		labelsField.handleChange(
																			readLabels(table, next),
																		);
																	}}
																/>
															)
														}
													</group.Subscribe>
													{message === undefined &&
														read !== undefined &&
														"labels" in read && (
															<LabelsPreview
																labels={read.labels}
																header={read.header}
															/>
														)}
												</>
											);
										}}
									</group.Field>
								)}
							</group.Field>
						)
					}
				</group.Subscribe>
			</FieldSet>
		);
	},
});

function AxisSummary({ span }: { span: AxisSpan }) {
	const plan = planAxis(span);
	const day = monthEndDay(span);
	if (plan === undefined) {
		return null;
	}
	return (
		<div role="status" className="flex flex-col gap-0.5 text-sm tabular-nums">
			{plan.isOverLimit ? (
				<span className="text-destructive">
					<span className="font-medium">{plural(plan.count, "step")}</span> ·
					over the {formatCount(MAX_TIMESTEPS)} limit
				</span>
			) : (
				<>
					<span>
						<span className="font-medium">{plural(plan.count, "step")}</span>{" "}
						<span className="text-muted-foreground">
							·{" "}
							{plan.count === 1 ? plan.first : `${plan.first} to ${plan.last}`}
						</span>
					</span>
					{day !== undefined && (
						<span className="text-muted-foreground text-xs">
							Months without day {day} use their last day.
						</span>
					)}
				</>
			)}
		</div>
	);
}
