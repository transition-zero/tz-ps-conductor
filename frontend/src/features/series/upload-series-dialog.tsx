import { CheckCircleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useStore } from "@tanstack/react-form";
import { useMemo } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { FieldMessage } from "#/features/forms/field-message";
import { formatCount, formatNumber, plural } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkSeriesItem } from "#/sdk/generated/model/networkSeriesItem";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Field, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { Label } from "#/ui/components/label";
import { RadioGroup, RadioGroupItem } from "#/ui/components/radio-group";
import { ColumnPicker, type FileText, wideFile } from "./column-picker";
import {
	previewCsv,
	readSeriesCsv,
	type SeriesColumns,
	type SeriesCsvRead,
	type SeriesHeaderRead,
	type ValueColumn,
} from "./csv";
import type { FillMethod } from "./fill";
import type { SeriesAddress } from "./series-read";
import { seriesStatistics } from "./series-read";
import {
	SaveFooter,
	SaveProblems,
	SeriesWriteDialog,
	useSeriesSave,
	type VersionText,
	VersionTextFields,
} from "./series-save";
import { Statistics } from "./series-statistics";
import {
	FillOptions,
	GapPreview,
	GapSummary,
	MatchLine,
	OffAxisRows,
} from "./two-column-preview";
import {
	planUpload,
	type TwoColumnPlan,
	type UploadPlan,
	uploadDescription,
	uploadTitle,
} from "./upload-plan";

interface UploadSeriesDialogProps {
	network: Network;
	address: SeriesAddress;
	unit: string | null;
	// The series as held, or undefined where the field has none.
	held: NetworkSeriesItem | undefined;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function UploadSeriesDialog({
	open,
	onOpenChange,
	...props
}: UploadSeriesDialogProps) {
	return (
		<SeriesWriteDialog
			open={open}
			onOpenChange={onOpenChange}
			className="sm:max-w-xl sm:has-[[data-wide]]:max-w-5xl"
		>
			{(body) => <UploadSeries {...props} {...body} />}
		</SeriesWriteDialog>
	);
}

type ColumnRole = "labels" | "values";

interface UploadValues {
	file: File | undefined;
	/** Set only for a file of more than two columns, which offers a column picker. */
	wide: FileText | undefined;
	labelsColumn: number | undefined;
	valuesColumn: number | undefined;
	assign: ColumnRole;
	read: SeriesCsvRead | undefined;
	fill: FillMethod;
	constant: string;
	ignoreOffAxis: boolean;
	version: VersionText;
}

const DEFAULT_COLUMNS: SeriesColumns = { labels: 0, values: 1 };

function readColumns(
	text: string,
	labels: number | undefined,
	values: number | undefined,
): SeriesCsvRead {
	return values === undefined
		? { problem: "Choose the values column: click its header." }
		: readSeriesCsv(text, { labels, values });
}

function columnRoles(
	labels: number | undefined,
	values: number | undefined,
): Map<number, string> {
	const roles = new Map<number, string>();
	if (labels !== undefined) {
		roles.set(labels, "Labels");
	}
	if (values !== undefined) {
		roles.set(values, "Values");
	}
	return roles;
}

function planReady(plan: UploadPlan | undefined): ExtendedFloat[] | undefined {
	return plan !== undefined && "ready" in plan ? plan.ready : undefined;
}

function previewValues(plan: TwoColumnPlan): ExtendedFloat[] {
	return "values" in plan.fill
		? plan.fill.values
		: plan.match.values.flatMap((value) =>
				value === undefined ? [] : [value],
			);
}

function UploadSeries({
	network,
	address,
	unit,
	held,
	onSubmittingChange,
	onDone,
}: Omit<UploadSeriesDialogProps, "open" | "onOpenChange"> & {
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { network: name, attribute, component } = address;
	const { save, reload, stale, refusal, clear } = useSeriesSave({
		network,
		address,
		held,
	});
	const labels = useMemo(() => network.timesteps ?? [], [network.timesteps]);

	const defaultValues: UploadValues = {
		file: undefined,
		wide: undefined,
		labelsColumn: DEFAULT_COLUMNS.labels,
		valuesColumn: DEFAULT_COLUMNS.values,
		assign: "values",
		read: undefined,
		fill: "refuse",
		constant: "0",
		ignoreOffAxis: false,
		version: {
			title: uploadTitle(attribute, component, undefined),
			description: "",
		},
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: async ({ value }) => {
			const values =
				value.read === undefined || "problem" in value.read
					? undefined
					: planReady(planUpload(value.read, labels, value));
			if (values === undefined) {
				return;
			}
			onSubmittingChange(true);
			try {
				const outcome = await save(values, value.version);
				if (outcome === "unchanged") {
					toast(
						`Nothing to save: the file holds the ${attribute} series of ${component} already.`,
					);
				} else if (outcome === "saved") {
					toast.success(`Uploaded ${attribute} for ${component}.`);
				}
				if (outcome !== "refused") {
					onDone();
				}
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const values = useStore(form.store, (state) => state.values);
	const {
		read,
		file,
		fill,
		constant,
		ignoreOffAxis,
		wide: wideRead,
		labelsColumn,
		valuesColumn,
		assign,
	} = values;

	const pickColumns = (
		text: string,
		labels: number | undefined,
		values: number | undefined,
	) => {
		form.setFieldValue("labelsColumn", labels);
		form.setFieldValue("valuesColumn", values);
		form.setFieldValue("read", readColumns(text, labels, values));
	};
	const plan = useMemo(
		() =>
			read === undefined || "problem" in read
				? read
				: planUpload(read, labels, { fill, constant, ignoreOffAxis }),
		[read, labels, fill, constant, ignoreOffAxis],
	);
	const problem =
		plan !== undefined && "problem" in plan ? plan.problem : undefined;
	const twoColumns =
		plan !== undefined && "columns" in plan && plan.columns === 2
			? plan
			: undefined;
	const unitWarning =
		twoColumns === undefined
			? undefined
			: headerUnitWarning(twoColumns.header, attribute, unit);
	const wide =
		twoColumns !== undefined &&
		(twoColumns.gaps.length > 0 || twoColumns.match.offAxis.length > 0);

	const auto = {
		title: uploadTitle(attribute, component, plan),
		description: uploadDescription(file, plan, values),
	};

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>
					Upload {attribute} for {component}
				</DialogTitle>
				<DialogDescription>
					A CSV of one value per timestep{" "}
					{held === undefined ? "becomes the series" : "replaces the series"} in
					a new version of {name}.
				</DialogDescription>
			</DialogHeader>
			<SaveProblems
				name={name}
				stale={stale}
				onReload={() => void reload()}
				refusal={refusal.form}
			/>
			<div
				data-wide={wide || undefined}
				className={
					wide
						? "grid items-start gap-x-6 gap-y-4 md:grid-cols-2"
						: "grid gap-4"
				}
			>
				<div className="grid min-w-0 gap-4">
					<form.Field name="file">
						{(field) => (
							<Field data-invalid={problem !== undefined}>
								<FieldLabel htmlFor="upload-series-file">CSV file</FieldLabel>
								<Input
									id="upload-series-file"
									type="file"
									accept=".csv,text/csv"
									aria-invalid={problem !== undefined}
									onBlur={field.handleBlur}
									onChange={(event) => {
										const chosen = event.target.files?.[0];
										field.handleChange(chosen);
										form.setFieldValue("wide", undefined);
										form.setFieldValue("assign", "values");
										form.setFieldValue("labelsColumn", DEFAULT_COLUMNS.labels);
										form.setFieldValue("valuesColumn", DEFAULT_COLUMNS.values);
										form.setFieldValue("read", undefined);
										void chosen?.text().then((text) => {
											if (form.getFieldValue("file") !== chosen) {
												return;
											}
											const wide = wideFile(text, previewCsv(text), 2);
											form.setFieldValue("wide", wide);
											form.setFieldValue(
												"read",
												readSeriesCsv(
													text,
													wide === undefined ? undefined : DEFAULT_COLUMNS,
												),
											);
										});
									}}
								/>
								<FieldMessage
									error={problem}
									description="One column of values, or two: timestep and value; from more, pick them. A first row that is not a number is read as the header."
								/>
							</Field>
						)}
					</form.Field>
					{wideRead !== undefined && (
						<div data-wide className="min-w-0">
							<ColumnPicker
								preview={wideRead.preview}
								roles={columnRoles(labelsColumn, valuesColumn)}
								onPick={(column) =>
									assign === "labels"
										? pickColumns(
												wideRead.text,
												column,
												valuesColumn === column ? undefined : valuesColumn,
											)
										: pickColumns(
												wideRead.text,
												labelsColumn === column ? undefined : labelsColumn,
												column,
											)
								}
							>
								<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
									<RadioGroup
										aria-label="Column role"
										value={assign}
										onValueChange={(next) =>
											form.setFieldValue(
												"assign",
												next === "labels" ? "labels" : "values",
											)
										}
										className="flex w-auto gap-4"
									>
										{(["labels", "values"] as const).map((role) => (
											<Label
												key={role}
												htmlFor={`upload-series-assign-${role}`}
												className="font-normal"
											>
												<RadioGroupItem
													id={`upload-series-assign-${role}`}
													value={role}
												/>
												{role === "labels" ? "Labels" : "Values"}
											</Label>
										))}
									</RadioGroup>
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={labelsColumn === undefined}
										onClick={() =>
											pickColumns(wideRead.text, undefined, valuesColumn)
										}
									>
										No labels
									</Button>
								</div>
							</ColumnPicker>
						</div>
					)}
					{plan !== undefined && "columns" in plan && plan.columns === 1 && (
						<UploadPreview
							column={plan.column}
							axis={labels.length}
							attribute={attribute}
							unit={unit}
							held={held}
						/>
					)}
					{twoColumns !== undefined && (
						<>
							<MatchLine plan={twoColumns} />
							{unitWarning !== undefined && (
								<p className="text-sm text-warning">{unitWarning}</p>
							)}
							<GapSummary plan={twoColumns} axis={labels} />
							{twoColumns.gaps.length > 0 && (
								<FillOptions
									fill={fill}
									constant={constant}
									problem={
										"problem" in twoColumns.fill
											? twoColumns.fill.problem
											: undefined
									}
									onFillChange={(next) => form.setFieldValue("fill", next)}
									onConstantChange={(next) =>
										form.setFieldValue("constant", next)
									}
								/>
							)}
							<OffAxisRows
								plan={twoColumns}
								ignore={ignoreOffAxis}
								onIgnoreChange={(next) =>
									form.setFieldValue("ignoreOffAxis", next)
								}
							/>
						</>
					)}
				</div>
				<div className="grid gap-4">
					{twoColumns !== undefined && (
						<>
							<GapPreview
								plan={twoColumns}
								axis={labels}
								attribute={attribute}
							/>
							<Statistics values={previewValues(twoColumns)} />
						</>
					)}
					<VersionTextFields
						form={form}
						fields="version"
						idPrefix="upload-series"
						auto={auto}
						refusal={refusal}
						onEdit={clear}
					/>
				</div>
			</div>
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
					<SaveFooter
						submitting={submitting}
						ready={planReady(plan) !== undefined}
						onCancel={onDone}
					/>
				)}
			</form.Subscribe>
		</form>
	);
}

function headerUnitWarning(
	header: SeriesHeaderRead | undefined,
	attribute: string,
	unit: string | null,
): string | undefined {
	return header?.unit === undefined || header.unit === unit
		? undefined
		: unit === null
			? `The header's unit is ${header.unit}; ${attribute} has no unit.`
			: `The header's unit is ${header.unit}; ${attribute} is in ${unit}.`;
}

function UploadPreview({
	column: { values, header },
	axis,
	attribute,
	unit,
	held,
}: {
	column: ValueColumn;
	axis: number;
	attribute: string;
	unit: string | null;
	held: NetworkSeriesItem | undefined;
}) {
	const gap = axis - values.length;
	const unitWarning = headerUnitWarning(header, attribute, unit);
	const heldMean =
		held === undefined ? undefined : seriesStatistics(held.values).mean;
	return (
		<div className="flex flex-col gap-2">
			{gap === 0 ? (
				<p role="status" className="flex items-start gap-1.5 text-sm">
					<CheckCircleIcon
						aria-hidden
						className="mt-0.5 size-4 shrink-0 text-success"
						weight="fill"
					/>
					<span>
						<span className="font-medium">
							{plural(values.length, "value")}, matches the time axis
						</span>{" "}
						<span className="text-muted-foreground">
							· one column,{" "}
							{header === undefined ? "no header" : `header “${header.text}”`}
						</span>
					</span>
				</p>
			) : (
				<Alert variant="destructive">
					<WarningCircleIcon />
					<AlertTitle>
						{plural(values.length, "value")}, the time axis has{" "}
						{formatCount(axis)}
					</AlertTitle>
					<AlertDescription>
						A one-column file needs one value per timestep, in axis order. This
						one{" "}
						{gap > 0
							? `is ${formatCount(gap)} short.`
							: `has ${formatCount(-gap)} too many.`}{" "}
						To match values by label instead, add a timestep column.
					</AlertDescription>
				</Alert>
			)}
			{unitWarning !== undefined && (
				<p className="text-sm text-warning">{unitWarning}</p>
			)}
			<Statistics values={values} />
			<p className="text-muted-foreground text-xs">
				{held === undefined
					? ""
					: `Replaces the current series (${plural(held.values.length, "value")}${heldMean === undefined ? "" : `, mean ${formatNumber(heldMean)}`}). `}
				Values are matched to timesteps by position.
			</p>
		</div>
	);
}
