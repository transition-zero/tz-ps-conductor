import { CheckCircleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useStore } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { FieldMessage } from "#/features/forms/field-message";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { useRefusal } from "#/features/forms/refusal";
import { formatCount, formatNumber, plural } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkSeriesItem } from "#/sdk/generated/model/networkSeriesItem";
import { useWriteNetworkSeriesItem } from "#/sdk/generated/networks/networks";
import {
	Alert,
	AlertAction,
	AlertDescription,
	AlertTitle,
} from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Field, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { Textarea } from "#/ui/components/textarea";
import {
	readSeriesCsv,
	type SeriesCsvRead,
	type SeriesHeaderRead,
	type ValueColumn,
} from "./csv";
import type { FillMethod } from "./fill";
import type { SeriesAddress } from "./series-read";
import { seriesStatistics } from "./series-read";
import { Statistics } from "./series-statistics";
import { ifMatch, settle } from "./series-write";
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
	const [submitting, setSubmitting] = useState(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !submitting) {
					onOpenChange(next);
				}
			}}
		>
			<DialogContent className="sm:max-w-xl sm:has-[[data-wide]]:max-w-5xl">
				{open && (
					<UploadSeries
						{...props}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

interface UploadValues {
	file: File | undefined;
	read: SeriesCsvRead | undefined;
	fill: FillMethod;
	constant: string;
	ignoreOffAxis: boolean;
	title: string;
	description: string;
}

function sameValues(
	held: readonly ExtendedFloat[],
	read: readonly ExtendedFloat[],
): boolean {
	return (
		held.length === read.length &&
		held.every((value, index) => value === read[index])
	);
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
	address: { project, network: name, type, attribute, component },
	unit,
	held,
	onSubmittingChange,
	onDone,
}: Omit<UploadSeriesDialogProps, "open" | "onOpenChange"> & {
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const [stale, setStale] = useState(false);
	const { refusal, reset, refuse, clear } = useRefusal<
		"title" | "description"
	>();
	const write = useWriteNetworkSeriesItem({
		request: { headers: ifMatch(held?.version_id ?? network.version_id) },
	});
	const labels = useMemo(() => network.timesteps ?? [], [network.timesteps]);

	const reload = async () => {
		await settle(queryClient, network);
		setStale(false);
	};

	const defaultValues: UploadValues = {
		file: undefined,
		read: undefined,
		fill: "refuse",
		constant: "0",
		ignoreOffAxis: false,
		title: uploadTitle(attribute, component, undefined),
		description: "",
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: async ({ value }) => {
			reset();
			setStale(false);
			const values =
				value.read === undefined || "problem" in value.read
					? undefined
					: planReady(planUpload(value.read, labels, value));
			if (values === undefined) {
				return;
			}
			if (held !== undefined && sameValues(held.values, values)) {
				toast(
					`Nothing to save: the file holds the ${attribute} series of ${component} already.`,
				);
				onDone();
				return;
			}
			onSubmittingChange(true);
			try {
				try {
					await write.mutateAsync({
						project,
						name,
						type,
						attribute,
						componentName: component,
						data: { values },
						params: {
							title: value.title.trim() || undefined,
							description: value.description.trim() || undefined,
						},
					});
				} catch (error) {
					const problem = readProblem(error);
					const slug = problem === undefined ? undefined : problemSlug(problem);
					if (slug === "precondition-failed" || slug === "version-conflict") {
						setStale(true);
					} else {
						refuse(error, ["title", "description"]);
					}
					return;
				}
				await settle(queryClient, network);
				toast.success(`Uploaded ${attribute} for ${component}.`);
				onDone();
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const values = useStore(form.store, (state) => state.values);
	const { read, file, fill, constant, ignoreOffAxis } = values;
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

	// A title or description still as the dialog wrote it follows the choices; one
	// the person typed is kept.
	const autoTitle = uploadTitle(attribute, component, plan);
	const autoDescription = uploadDescription(file, plan, values);
	const auto = useRef({ title: autoTitle, description: autoDescription });
	useEffect(() => {
		const title = form.getFieldValue("title");
		const description = form.getFieldValue("description");
		if (title === auto.current.title) {
			form.setFieldValue("title", autoTitle);
		}
		if (description.trim() === "" || description === auto.current.description) {
			form.setFieldValue("description", autoDescription);
		}
		auto.current = { title: autoTitle, description: autoDescription };
	}, [form, autoTitle, autoDescription]);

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
			{stale && (
				<Alert variant="destructive">
					<AlertTitle>{name} changed since you opened it.</AlertTitle>
					<AlertDescription>Reload it, then save again.</AlertDescription>
					<AlertAction>
						<Button
							type="button"
							size="sm"
							variant="outline"
							onClick={() => void reload()}
						>
							Reload
						</Button>
					</AlertAction>
				</Alert>
			)}
			{refusal.form !== undefined && (
				<Alert variant="destructive">
					<AlertTitle>Could not save the series.</AlertTitle>
					<AlertDescription>{refusal.form}</AlertDescription>
				</Alert>
			)}
			<div
				data-wide={wide || undefined}
				className={
					wide
						? "grid items-start gap-x-6 gap-y-4 md:grid-cols-2"
						: "grid gap-4"
				}
			>
				<div className="grid gap-4">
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
										form.setFieldValue("read", undefined);
										void chosen?.text().then((text) => {
											if (form.getFieldValue("file") === chosen) {
												form.setFieldValue("read", readSeriesCsv(text));
											}
										});
									}}
								/>
								<FieldMessage
									error={problem}
									description="One column of values, or two: timestep and value. A first row that is not a number is read as the header."
								/>
							</Field>
						)}
					</form.Field>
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
					<form.Field name="title">
						{(field) => (
							<Field data-invalid={refusal.fields.title !== undefined}>
								<FieldLabel htmlFor="upload-series-title">
									Version title
								</FieldLabel>
								<Input
									id="upload-series-title"
									value={field.state.value}
									aria-invalid={refusal.fields.title !== undefined}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clear("title");
										field.handleChange(event.target.value);
									}}
								/>
								<FieldMessage
									error={refusal.fields.title}
									description="Left blank, the server titles the version."
								/>
							</Field>
						)}
					</form.Field>
					<form.Field name="description">
						{(field) => (
							<Field data-invalid={refusal.fields.description !== undefined}>
								<FieldLabel htmlFor="upload-series-description">
									Description
									<span className="font-normal text-muted-foreground">
										(optional)
									</span>
								</FieldLabel>
								<Textarea
									id="upload-series-description"
									value={field.state.value}
									placeholder="What changed and why"
									onBlur={field.handleBlur}
									onChange={(event) => {
										clear("description");
										field.handleChange(event.target.value);
									}}
								/>
								<FieldMessage error={refusal.fields.description} />
							</Field>
						)}
					</form.Field>
				</div>
			</div>
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={submitting}
							onClick={onDone}
						>
							Cancel
						</Button>
						<Button
							type="submit"
							disabled={submitting || planReady(plan) === undefined}
						>
							{submitting ? "Saving…" : "Save as a new version"}
						</Button>
					</DialogFooter>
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
