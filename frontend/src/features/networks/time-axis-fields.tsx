import { CheckCircleIcon } from "@phosphor-icons/react";
import { withFieldGroup } from "#/features/forms/app-form";
import { FieldMessage } from "#/features/forms/field-message";
import { shownError } from "#/features/forms/refusal";
import { ColumnPicker } from "#/features/series/column-picker";
import {
	type CsvTable,
	type LabelsRead,
	parseCsv,
	readLabels,
} from "#/features/series/csv";
import { formatCount, plural } from "#/lib/format-number";
import {
	Field,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "#/ui/components/field";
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
import { ToggleGroup, ToggleGroupItem } from "#/ui/components/toggle-group";
import {
	type AxisSpan,
	defaultSpan,
	everyProblem,
	generateTimesteps,
	labelsProblem,
	MAX_TIMESTEPS,
	PRESETS,
	planAxis,
	STEP_CHOICES,
	type StepChoice,
	stepChoiceOf,
	stepWords,
	UNITS,
	type Unit,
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

function startProblem(values: TimeAxisValues): string | undefined {
	const plan = planAxis(values);
	return "problem" in plan && plan.problem === "Enter the start."
		? plan.problem
		: undefined;
}

function endProblem(values: TimeAxisValues): string | undefined {
	if (startProblem(values) !== undefined) {
		return undefined;
	}
	if (everyProblem(values.every, values.unit) !== undefined) {
		return undefined;
	}
	const plan = planAxis(values);
	return "problem" in plan ? plan.problem : undefined;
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

const UNIT_ITEMS = UNITS.map((unit) => ({ value: unit, label: unit }));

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
									<span className="truncate">{label}</span>
								</li>
							))}
						</ol>
					</div>
				))}
			</div>
		</div>
	);
}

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
		const inMode = (mode: AxisMode) => group.getFieldValue("mode") === mode;
		const values = () => group.state.values;

		return (
			<FieldSet className="gap-3">
				<FieldLegend variant="label" className="mb-0">
					Time axis
				</FieldLegend>
				<group.Field name="mode">
					{(field) => (
						<Tabs
							value={field.state.value}
							onValueChange={(next: AxisMode) => {
								onEdit();
								field.handleChange(next);
							}}
						>
							<TabsList>
								{offerNone && <TabsTrigger value="none">None</TabsTrigger>}
								<TabsTrigger value="define">Define</TabsTrigger>
								<TabsTrigger value="csv">Upload CSV</TabsTrigger>
							</TabsList>
						</Tabs>
					)}
				</group.Field>
				<group.Subscribe selector={(state) => state.values.mode}>
					{(mode) =>
						mode === "define" ? (
							<>
								<div className="grid grid-cols-2 gap-4">
									<group.Field
										name="start"
										validators={{
											onChange: () =>
												inMode("define") ? startProblem(values()) : undefined,
										}}
									>
										{(field) => {
											const message = shownError(undefined, field.state.meta);
											return (
												<Field data-invalid={message !== undefined}>
													<FieldLabel htmlFor={`${idPrefix}-start`}>
														Start
													</FieldLabel>
													<Input
														id={`${idPrefix}-start`}
														type="datetime-local"
														value={field.state.value}
														onBlur={field.handleBlur}
														onChange={(event) => {
															onEdit();
															field.handleChange(event.target.value);
														}}
														aria-invalid={message !== undefined}
													/>
													<FieldMessage error={message} />
												</Field>
											);
										}}
									</group.Field>
									<group.Field
										name="end"
										validators={{
											onChangeListenTo: ["start", "every", "unit"],
											onChange: () =>
												inMode("define") ? endProblem(values()) : undefined,
										}}
									>
										{(field) => {
											const message = shownError(refusal, field.state.meta);
											return (
												<Field data-invalid={message !== undefined}>
													<FieldLabel htmlFor={`${idPrefix}-end`}>
														End (inclusive)
													</FieldLabel>
													<Input
														id={`${idPrefix}-end`}
														type="datetime-local"
														value={field.state.value}
														onBlur={field.handleBlur}
														onChange={(event) => {
															onEdit();
															field.handleChange(event.target.value);
														}}
														aria-invalid={message !== undefined}
													/>
													<FieldMessage error={message} />
												</Field>
											);
										}}
									</group.Field>
								</div>
								<group.Subscribe selector={(state) => state.values.preset}>
									{(selected) => (
										<Field>
											<ToggleGroup
												aria-label="Step"
												className="h-8 w-full gap-0 bg-muted p-[3px] text-muted-foreground"
												value={[selected]}
												onValueChange={(next) => {
													const choice = STEP_CHOICES.find(
														(item) => item === next[0],
													);
													if (choice === undefined) {
														return;
													}
													onEdit();
													if (choice !== "Custom") {
														group.setFieldValue("unit", PRESETS[choice].unit);
														group.setFieldValue("every", PRESETS[choice].every);
													}
													group.setFieldValue("preset", choice);
												}}
											>
												{STEP_CHOICES.map((choice) => (
													<ToggleGroupItem
														key={choice}
														value={choice}
														className="h-full flex-1 rounded-md border border-transparent px-1.5 text-foreground/60 hover:bg-transparent hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm dark:text-muted-foreground dark:aria-pressed:border-input dark:aria-pressed:bg-input/30 dark:aria-pressed:text-foreground"
													>
														{choice}
													</ToggleGroupItem>
												))}
											</ToggleGroup>
											<FieldLabel htmlFor={`${idPrefix}-every`}>
												Every
											</FieldLabel>
											<div className="grid grid-cols-2 gap-4">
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
													{(field) => {
														const message = shownError(
															undefined,
															field.state.meta,
														);
														return (
															<div className="flex flex-col gap-2">
																<Input
																	id={`${idPrefix}-every`}
																	inputMode="numeric"
																	disabled={selected !== "Custom"}
																	value={field.state.value}
																	onBlur={field.handleBlur}
																	onChange={(event) => {
																		onEdit();
																		field.handleChange(
																			event.target.value.trim(),
																		);
																	}}
																	aria-invalid={message !== undefined}
																/>
																<FieldMessage error={message} />
															</div>
														);
													}}
												</group.Field>
												<group.Field name="unit">
													{(field) => (
														<Select
															value={field.state.value}
															disabled={selected !== "Custom"}
															onValueChange={(next: Unit | null) => {
																onEdit();
																group.setFieldMeta("every", (meta) => ({
																	...meta,
																	isTouched: true,
																}));
																field.handleChange(next ?? "hours");
															}}
															items={UNIT_ITEMS}
														>
															<SelectTrigger
																aria-label="Unit"
																className="w-full"
															>
																<SelectValue />
															</SelectTrigger>
															<SelectContent>
																{UNIT_ITEMS.map((item) => (
																	<SelectItem
																		key={item.value}
																		value={item.value}
																	>
																		{item.label}
																	</SelectItem>
																))}
															</SelectContent>
														</Select>
													)}
												</group.Field>
											</div>
										</Field>
									)}
								</group.Subscribe>
								<group.Subscribe selector={(state) => state.values}>
									{(current) => <AxisSummary span={current} />}
								</group.Subscribe>
								<FieldMessage description="The labels carry no time zone." />
							</>
						) : mode === "csv" ? (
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
														<FieldLabel htmlFor={`${idPrefix}-labels`}>
															Timestep labels
														</FieldLabel>
														<Input
															id={`${idPrefix}-labels`}
															type="file"
															accept=".csv,text/csv"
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
															aria-invalid={message !== undefined}
														/>
														<FieldMessage
															error={message}
															description={`A CSV of one label per row, in axis order; from several columns, pick one. Up to ${formatCount(MAX_TIMESTEPS)} rows.`}
														/>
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
						) : (
							<FieldMessage description="The network starts with no time axis." />
						)
					}
				</group.Subscribe>
			</FieldSet>
		);
	},
});

function AxisSummary({ span }: { span: AxisSpan }) {
	const plan = planAxis(span);
	return (
		<div
			role="status"
			className="flex flex-col gap-0.5 rounded-lg bg-muted/60 px-3 py-2 text-sm"
		>
			{"problem" in plan ? (
				<span className="text-muted-foreground">
					Fill in the start, end and step to see the timesteps.
				</span>
			) : (
				<>
					<span>
						<span className="font-medium tabular-nums">
							{plural(plan.count, "timestep")}
						</span>{" "}
						<span className="text-muted-foreground">
							{stepWords(span.every, span.unit)}, <Mono>{plan.first}</Mono> to{" "}
							<Mono>{plan.last}</Mono>
						</span>
					</span>
					{!plan.endOnStep && (
						<span className="text-muted-foreground text-xs">
							The end, {span.end}, is not on a step, so the last timestep is{" "}
							{plan.last}.
						</span>
					)}
				</>
			)}
		</div>
	);
}
