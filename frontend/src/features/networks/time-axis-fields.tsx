import { CheckCircleIcon } from "@phosphor-icons/react";
import { withFieldGroup } from "#/features/forms/app-form";
import { FieldMessage } from "#/features/forms/field-message";
import { shownError } from "#/features/forms/refusal";
import {
	ColumnPicker,
	type FileText,
	wideFile,
} from "#/features/series/column-picker";
import { type LabelsRead, previewCsv, readLabels } from "#/features/series/csv";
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
import {
	type AxisSpan,
	defaultSpan,
	generateTimesteps,
	hoursProblem,
	labelsProblem,
	MAX_TIMESTEPS,
	planAxis,
	STEPS,
	type Step,
	stepWords,
} from "./timesteps";

export type AxisMode = "none" | "define" | "csv";

export interface TimeAxisValues extends AxisSpan {
	mode: AxisMode;
	file: File | undefined;
	/** Set only for a file of more than one column, which offers a column picker. */
	wide: FileText | undefined;
	column: number;
	labels: LabelsRead | undefined;
}

export function defaultTimeAxis(mode: AxisMode): TimeAxisValues {
	return {
		mode,
		...defaultSpan(),
		file: undefined,
		wide: undefined,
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
	if (values.step === "nh" && hoursProblem(values.hours) !== undefined) {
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

const STEP_ITEMS = (Object.entries(STEPS) as [Step, { label: string }][]).map(
	([value, { label }]) => ({ value, label }),
);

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
											onChangeListenTo: ["start", "step", "hours"],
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
								<div className="grid grid-cols-2 gap-4">
									<group.Field name="step">
										{(field) => (
											<Field>
												<FieldLabel htmlFor={`${idPrefix}-step`}>
													Step
												</FieldLabel>
												<Select
													value={field.state.value}
													onValueChange={(next) => {
														onEdit();
														field.handleChange(next ?? "1h");
													}}
													items={STEP_ITEMS}
												>
													<SelectTrigger
														id={`${idPrefix}-step`}
														className="w-full"
													>
														<SelectValue />
													</SelectTrigger>
													<SelectContent>
														{STEP_ITEMS.map((item) => (
															<SelectItem key={item.value} value={item.value}>
																{item.label}
															</SelectItem>
														))}
													</SelectContent>
												</Select>
											</Field>
										)}
									</group.Field>
									<group.Subscribe selector={(state) => state.values.step}>
										{(step) =>
											step === "nh" && (
												<group.Field
													name="hours"
													validators={{
														onChange: ({ value }) =>
															inMode("define") &&
															group.getFieldValue("step") === "nh"
																? hoursProblem(value)
																: undefined,
													}}
												>
													{(field) => {
														const message = shownError(
															undefined,
															field.state.meta,
														);
														return (
															<Field data-invalid={message !== undefined}>
																<FieldLabel htmlFor={`${idPrefix}-hours`}>
																	Hours per step
																</FieldLabel>
																<Input
																	id={`${idPrefix}-hours`}
																	inputMode="numeric"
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
															</Field>
														);
													}}
												</group.Field>
											)
										}
									</group.Subscribe>
								</div>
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
																group.setFieldValue("wide", undefined);
																group.setFieldValue("column", 0);
																labelsField.handleChange(undefined);
																void file?.text().then((text) => {
																	if (group.getFieldValue("file") !== file) {
																		return;
																	}
																	const wide = wideFile(
																		text,
																		previewCsv(text),
																		1,
																	);
																	group.setFieldValue("wide", wide);
																	labelsField.handleChange(
																		readLabels(
																			text,
																			wide === undefined ? undefined : 0,
																		),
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
															[state.values.wide, state.values.column] as const
														}
													>
														{([wide, column]) =>
															wide !== undefined && (
																<ColumnPicker
																	preview={wide.preview}
																	roles={new Map([[column, "Timestep"]])}
																	onPick={(next) => {
																		onEdit();
																		group.setFieldValue("column", next);
																		labelsField.handleChange(
																			readLabels(wide.text, next),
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
							{stepWords(span.step, span.hours)}, <Mono>{plan.first}</Mono> to{" "}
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
