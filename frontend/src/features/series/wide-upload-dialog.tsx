import { CheckCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { toast } from "sonner";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import { singular, typeLabel } from "#/features/components/type-label";
import { useAppForm } from "#/features/forms/app-form";
import { FieldControl, FieldMessage } from "#/features/forms/field-message";
import { readProblem } from "#/features/forms/problem";
import { formatCount, plural } from "#/lib/format-number";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { Network } from "#/sdk/generated/model/network";
import {
	Alert,
	AlertAction,
	AlertDescription,
	AlertTitle,
} from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Field, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { readWideCsv, type WideCsvRead } from "./csv";
import type { FillMethod } from "./fill";
import { attributeSeriesQueryOptions } from "./series-read";
import {
	SaveFooter,
	SaveProblems,
	SeriesWriteDialog,
	useSeriesPatch,
	type VersionText,
	VersionTextFields,
} from "./series-save";
import { FillOptions, OffAxisRows } from "./two-column-preview";
import {
	planWideUpload,
	type WideColumnPlan,
	type WideColumnState,
	type WidePlan,
	wideUploadText,
} from "./wide-upload";

interface WideUploadDialogProps {
	network: Network;
	type: string;
	componentType: string;
	field: FieldDescription;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function WideUploadDialog({
	open,
	onOpenChange,
	...props
}: WideUploadDialogProps) {
	return (
		<SeriesWriteDialog
			open={open}
			onOpenChange={onOpenChange}
			className="sm:max-w-xl sm:has-[[data-wide]]:max-w-5xl"
		>
			{(body) => <WideUpload {...props} {...body} />}
		</SeriesWriteDialog>
	);
}

interface WideValues {
	file: File | undefined;
	read: WideCsvRead | undefined;
	fill: FillMethod;
	constant: string;
	ignoreOffAxis: boolean;
	version: VersionText;
}

const STATES: Record<WideColumnState, string> = {
	changed: "replaces the series",
	new: "new series",
	unchanged: "unchanged",
	empty: "empty, left as it is",
	refused: "gaps not filled",
};

function WideUpload({
	network,
	type,
	componentType,
	field: { name: attribute, unit },
	onSubmittingChange,
	onDone,
}: Omit<WideUploadDialogProps, "open" | "onOpenChange"> & {
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { project, name } = network;
	const noun = useMemo(
		() => ({ one: singular(componentType), many: typeLabel(type) }),
		[componentType, type],
	);
	const rows = useQuery(componentRowsQueryOptions(project, name, type));
	const held = useQuery({
		...attributeSeriesQueryOptions(
			{ project, network: name, type, attribute },
			rows.data?.items.length ?? 0,
		),
		enabled: rows.data !== undefined,
	});
	const { begin, save, reload, stale, problems, refusal, clear } =
		useSeriesPatch(network, held.data?.version_id ?? network.version_id);
	const labels = useMemo(() => network.timesteps ?? [], [network.timesteps]);
	const target = useMemo(
		() =>
			rows.data === undefined || held.data === undefined
				? undefined
				: {
						network: name,
						noun,
						components: rows.data.items.map((row) => row.name),
						held: held.data.series,
					},
		[rows.data, held.data, name, noun],
	);

	const defaultValues: WideValues = {
		file: undefined,
		read: undefined,
		fill: "refuse",
		constant: "0",
		ignoreOffAxis: false,
		version: wideUploadText(attribute, noun, undefined, undefined, {
			fill: "refuse",
			constant: "0",
			ignoreOffAxis: false,
		}),
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: async ({ value }) => {
			const plan =
				value.read === undefined ||
				"problem" in value.read ||
				target === undefined
					? undefined
					: planWideUpload(value.read, labels, target, value);
			if (plan === undefined || "problem" in plan || !plan.patch) {
				return;
			}
			const written = Object.keys(plan.patch).length;
			begin();
			onSubmittingChange(true);
			try {
				const outcome = await save(
					written === 0 ? {} : { [type]: { [attribute]: plan.patch } },
					value.version,
				);
				if (outcome === "unchanged") {
					toast(
						`Nothing to save: the file holds the ${attribute} of every ${noun.one} already.`,
					);
				} else if (outcome === "saved") {
					toast.success(
						`Uploaded ${attribute} for ${plural(written, noun.one, noun.many)}.`,
					);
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
	const { read, file, fill, constant, ignoreOffAxis } = values;
	const plan = useMemo(
		() =>
			read === undefined || "problem" in read
				? read
				: target === undefined
					? undefined
					: planWideUpload(read, labels, target, {
							fill,
							constant,
							ignoreOffAxis,
						}),
		[read, labels, target, fill, constant, ignoreOffAxis],
	);
	const problem =
		plan !== undefined && "problem" in plan ? plan.problem : undefined;
	const planned = plan !== undefined && "match" in plan ? plan : undefined;
	const auto = wideUploadText(attribute, noun, file, plan, values);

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
					Upload {attribute} for every {noun.one}
				</DialogTitle>
				<DialogDescription>
					A CSV of timesteps and a column per {noun.one} saves every changed
					column as one new version of {name}. A {noun.one} with no column, or
					an empty one, keeps what it holds.
				</DialogDescription>
			</DialogHeader>
			{(rows.isError || held.isError) && (
				<Alert variant="destructive">
					<AlertTitle>Could not read the series.</AlertTitle>
					<AlertDescription>
						{readProblem(rows.error ?? held.error)?.detail ??
							"Try again later."}
					</AlertDescription>
					<AlertAction>
						<Button
							type="button"
							size="sm"
							variant="outline"
							onClick={() =>
								void (rows.isError ? rows.refetch() : held.refetch())
							}
						>
							Retry
						</Button>
					</AlertAction>
				</Alert>
			)}
			<SaveProblems
				name={name}
				stale={stale}
				onReload={() => void reload()}
				refusal={refusal.form}
				problems={problems}
			/>
			<div
				data-wide={planned !== undefined || undefined}
				className={
					planned === undefined
						? "grid gap-4"
						: "grid items-start gap-x-6 gap-y-4 md:grid-cols-2"
				}
			>
				<div className="grid gap-4">
					<form.Field name="file">
						{(field) => (
							<Field data-invalid={problem !== undefined}>
								<FieldLabel htmlFor="wide-upload-file">CSV file</FieldLabel>
								<FieldControl error={problem}>
									<Input
										id="wide-upload-file"
										type="file"
										accept=".csv,text/csv"
										disabled={target === undefined}
										onBlur={field.handleBlur}
										onChange={(event) => {
											const chosen = event.target.files?.[0];
											field.handleChange(chosen);
											form.setFieldValue("read", undefined);
											void chosen
												?.text()
												.then(readWideCsv, () => ({
													problem: "Could not read the file. Choose it again.",
												}))
												.then((read) => {
													if (form.getFieldValue("file") === chosen) {
														form.setFieldValue("read", read);
													}
												});
										}}
									/>
								</FieldControl>
								<FieldMessage
									description={`A timestep column, then one column per ${noun.one} headed by its name, as the template has.`}
								/>
							</Field>
						)}
					</form.Field>
					{planned !== undefined && (
						<>
							<WideMatchLine plan={planned} />
							<UnitWarning plan={planned} attribute={attribute} unit={unit} />
							<WideGaps
								plan={planned}
								fill={fill}
								constant={constant}
								onFillChange={(next) => form.setFieldValue("fill", next)}
								onConstantChange={(next) =>
									form.setFieldValue("constant", next)
								}
							/>
							<OffAxisRows
								plan={planned}
								ignore={ignoreOffAxis}
								onIgnoreChange={(next) =>
									form.setFieldValue("ignoreOffAxis", next)
								}
							/>
						</>
					)}
				</div>
				<div className="grid gap-4">
					{planned !== undefined && <ColumnTable columns={planned.columns} />}
					<VersionTextFields
						form={form}
						fields="version"
						idPrefix="wide-upload"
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
						ready={planned?.patch !== undefined}
						onCancel={onDone}
					/>
				)}
			</form.Subscribe>
		</form>
	);
}

function WideMatchLine({ plan }: { plan: WidePlan }) {
	return (
		<p role="status" className="flex items-start gap-1.5 text-sm">
			<CheckCircleIcon
				aria-hidden
				className="mt-0.5 size-4 shrink-0 text-success"
				weight="fill"
			/>
			<span>
				<span className="font-medium">
					{plural(plan.matched, "row")} matched by timestep
				</span>{" "}
				<span className="text-muted-foreground">
					· {plural(plan.columns.length, "column")}
				</span>
			</span>
		</p>
	);
}

function UnitWarning({
	plan,
	attribute,
	unit,
}: {
	plan: WidePlan;
	attribute: string;
	unit: string | null;
}) {
	const odd = plan.columns.filter(
		({ header }) => header.unit !== undefined && header.unit !== unit,
	);
	if (odd.length === 0) {
		return null;
	}
	const given = odd
		.map(({ component, header }) => `${component} [${header.unit}]`)
		.join(", ");
	return (
		<p className="text-sm text-warning">
			The header gives {given};{" "}
			{unit === null
				? `${attribute} has no unit.`
				: `${attribute} is in ${unit}.`}
		</p>
	);
}

function WideGaps({
	plan,
	fill,
	constant,
	onFillChange,
	onConstantChange,
}: {
	plan: WidePlan;
	fill: FillMethod;
	constant: string;
	onFillChange: (fill: FillMethod) => void;
	onConstantChange: (constant: string) => void;
}) {
	const gapped = plan.columns.filter(({ gaps }) => gaps > 0);
	if (gapped.length === 0) {
		return null;
	}
	const gaps = gapped.reduce((count, column) => count + column.gaps, 0);
	const where =
		gapped.length === 1
			? "in 1 column"
			: `across ${formatCount(gapped.length)} columns`;
	return (
		<>
			<Alert>
				<WarningIcon />
				<AlertTitle>
					{`${plural(gaps, "timestep")} ${where} ${gaps === 1 ? "has" : "have"} no value`}
				</AlertTitle>
			</Alert>
			<FillOptions
				fill={fill}
				constant={constant}
				problem={plan.columns.find(({ problem }) => problem)?.problem}
				onFillChange={onFillChange}
				onConstantChange={onConstantChange}
			/>
		</>
	);
}

function ColumnTable({ columns }: { columns: readonly WideColumnPlan[] }) {
	return (
		<div className="max-h-72 overflow-auto rounded-lg border">
			<table aria-label="Columns" className="w-full text-sm">
				<thead className="bg-muted/50 text-muted-foreground text-xs">
					<tr>
						<th className="px-3 py-1.5 text-start font-medium">Component</th>
						<th className="px-3 py-1.5 text-end font-medium">Values</th>
						<th className="px-3 py-1.5 text-end font-medium">Gaps</th>
						<th className="px-3 py-1.5 text-start font-medium">Result</th>
					</tr>
				</thead>
				<tbody>
					{columns.map(({ component, matched, gaps, state }) => (
						<tr key={component} className="border-t">
							<td className="px-3 py-1.5 font-mono text-xs">{component}</td>
							<td className="px-3 py-1.5 text-end tabular-nums">
								{formatCount(matched)}
							</td>
							<td className="px-3 py-1.5 text-end tabular-nums">
								{formatCount(gaps)}
							</td>
							<td
								className={
									state === "refused"
										? "px-3 py-1.5 text-destructive"
										: state === "unchanged" || state === "empty"
											? "px-3 py-1.5 text-muted-foreground"
											: "px-3 py-1.5"
								}
							>
								{STATES[state]}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
