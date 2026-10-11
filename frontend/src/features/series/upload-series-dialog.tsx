import { CheckCircleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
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
import { readOneColumn, type ValueColumn, type ValueColumnRead } from "./csv";
import type { SeriesAddress } from "./series-read";
import { seriesStatistics } from "./series-read";
import { Statistics } from "./series-statistics";
import { ifMatch, settle } from "./series-write";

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
			<DialogContent className="sm:max-w-xl">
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
	read: ValueColumnRead | undefined;
	title: string;
	description: string;
}

function fileDescription(file: File): string {
	return `Uploaded from ${file.name}.`;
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
	const axis = network.timesteps?.length ?? 0;

	const reload = async () => {
		await settle(queryClient, network);
		setStale(false);
	};

	const defaultValues: UploadValues = {
		file: undefined,
		read: undefined,
		title: `Upload ${attribute} for ${component}`,
		description: "",
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: async ({ value }) => {
			reset();
			setStale(false);
			if (value.read === undefined || "problem" in value.read) {
				return;
			}
			const { values } = value.read;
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
			<form.Field name="file">
				{(fileField) => (
					<form.Field name="read">
						{(readField) => {
							const read = readField.state.value;
							return (
								<>
									<Field data-invalid={read !== undefined && "problem" in read}>
										<FieldLabel htmlFor="upload-series-file">
											CSV file
										</FieldLabel>
										<Input
											id="upload-series-file"
											type="file"
											accept=".csv,text/csv"
											aria-invalid={read !== undefined && "problem" in read}
											onBlur={fileField.handleBlur}
											onChange={(event) => {
												const file = event.target.files?.[0];
												const previous = fileField.state.value;
												const description = form.getFieldValue("description");
												if (
													file !== undefined &&
													(description.trim() === "" ||
														(previous !== undefined &&
															description === fileDescription(previous)))
												) {
													form.setFieldValue(
														"description",
														fileDescription(file),
													);
												}
												fileField.handleChange(file);
												readField.handleChange(undefined);
												void file?.text().then((text) => {
													if (form.getFieldValue("file") === file) {
														readField.handleChange(readOneColumn(text));
													}
												});
											}}
										/>
										<FieldMessage
											error={
												read !== undefined && "problem" in read
													? read.problem
													: undefined
											}
											description="One column of values, in axis order. A first row that is not a number is read as the header."
										/>
									</Field>
									{read !== undefined && "values" in read && (
										<UploadPreview
											column={read}
											axis={axis}
											attribute={attribute}
											unit={unit}
											held={held}
										/>
									)}
								</>
							);
						}}
					</form.Field>
				)}
			</form.Field>
			<form.Field name="title">
				{(field) => (
					<Field data-invalid={refusal.fields.title !== undefined}>
						<FieldLabel htmlFor="upload-series-title">Version title</FieldLabel>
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
			<form.Subscribe
				selector={(state) => [state.isSubmitting, state.values.read] as const}
			>
				{([submitting, read]) => (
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
							disabled={
								submitting ||
								read === undefined ||
								"problem" in read ||
								read.values.length !== axis
							}
						>
							{submitting ? "Saving…" : "Save as a new version"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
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
	const unitWarning =
		header?.unit === undefined || header.unit === unit
			? undefined
			: unit === null
				? `The header's unit is ${header.unit}; ${attribute} has no unit.`
				: `The header's unit is ${header.unit}; ${attribute} is in ${unit}.`;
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
							: `has ${formatCount(-gap)} too many.`}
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
