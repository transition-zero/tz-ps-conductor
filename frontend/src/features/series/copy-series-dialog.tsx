import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryOptions,
	getGetNetworkSeriesIndexQueryOptions,
	getListNetworksQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetFrameworkComponentTypeQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useEffect, useId, useMemo, useState } from "react";
import { familyMember } from "@/features/components/utils";
import { seriesPart } from "@/features/drafts/record";
import {
	changedSeries,
	type SeriesAddress,
	seriesAt,
} from "@/features/drafts/series-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { typeLabel } from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { problemOf } from "@/lib/errors";
import { own } from "@/lib/own";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Label } from "@/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Skeleton } from "@/ui/skeleton";
import { axisDifference, copySources, pick } from "./copy-source";
import { appliedPart, indexWithDraft, seriesWithDraft } from "./draft-sources";
import {
	type Between,
	type Finer,
	fitSeries,
	fitSummary,
	readAxis,
	resolution,
	type YearMatch,
} from "./fit";
import { FitSection } from "./fit-section";
import { loadSeries } from "./load-series";
import { SeriesChart } from "./series-chart";
import { SeriesPanelStatistics } from "./series-panel-statistics";
import { seriesQueryOptions, seriesStatistics } from "./series-read";

export interface CopySeriesDialogProps {
	project: string;
	network: string;
	// The version the draft's series edits are bound to.
	version: string;
	address: SeriesAddress;
	// The component as the draft names it, which a rename changes.
	componentName: string;
	unit: string | null;
	timesteps: readonly string[];
	// The draft's create of the component, where it creates it.
	createId?: string | null;
	// Hands the values and the source component's name over instead of writing them to the draft.
	onTake?: (values: readonly ExtendedFloat[], from: string) => void;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

interface CopyValues {
	network: string;
	type: string;
	component: string;
	attribute: string;
	any: boolean;
	years: YearMatch;
	between: Between;
	finer: Finer;
}

export function CopySeriesDialog({
	open,
	onOpenChange,
	...props
}: CopySeriesDialogProps) {
	const [busy, setBusy] = useState(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !busy) onOpenChange(next);
			}}
		>
			<DialogContent className="sm:max-w-180" showCloseButton={!busy}>
				<CopySeriesContent
					{...props}
					onBusyChange={setBusy}
					onDone={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

function CopySeriesContent({
	project,
	network,
	version,
	address,
	componentName,
	unit,
	timesteps,
	createId,
	onTake,
	onBusyChange,
	onDone,
}: Omit<CopySeriesDialogProps, "open" | "onOpenChange"> & {
	onBusyChange: (busy: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const { attribute, component } = address;
	const axis = useMemo(() => readAxis(timesteps), [timesteps]);
	const record = useDraftRecord(project, network);
	const [refusedAt, setRefusedAt] = useState<CopyValues>();

	const form = useForm({
		defaultValues: {
			network,
			type: address.type,
			component: "",
			attribute,
			any: false,
			years: "calendar",
			between: "line",
			finer: "mean",
		} satisfies CopyValues as CopyValues,
		onSubmit: async ({ value }) => {
			if (values === undefined || sourceField === undefined) return;
			if (onTake !== undefined) {
				onTake(values, sourceComponent ?? "");
				onDone();
				return;
			}
			const outcome = await loadSeries(
				project,
				network,
				version,
				address,
				values,
				timesteps,
				createId,
			);
			if (outcome === "stored") {
				track("series_edited", {
					via: "copy_from_component",
					component_type: address.type,
					attribute,
					cells: values.length,
				});
				onDone();
			} else setRefusedAt(value);
		},
	});
	const chosen = useStore(form.store, (state) => state.values);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
	useEffect(() => {
		onBusyChange(submitting);
		return () => onBusyChange(false);
	}, [submitting, onBusyChange]);

	const same = chosen.network === network;
	const listed = useQuery(getListNetworksQueryOptions(project));
	const sourceNetwork = useQuery(
		getGetNetworkQueryOptions(project, chosen.network),
	);
	const index = useQuery(
		getGetNetworkSeriesIndexQueryOptions(
			project,
			chosen.network,
			same ? { version } : undefined,
		),
	);
	const indexData = index.isSuccess ? index.data : undefined;
	const framework = sourceNetwork.isSuccess ? sourceNetwork.data.framework : "";

	const drafted = same ? appliedPart(record, version, timesteps) : undefined;
	const sources =
		indexData === undefined
			? undefined
			: copySources(
					same
						? indexWithDraft(indexData.series, record, drafted)
						: indexData.series,
					same ? address : undefined,
					attribute,
					chosen.any,
				);
	const typeOptions = [...(sources?.keys() ?? [])];
	const sourceType = pick(typeOptions, chosen.type);
	const byComponent =
		sourceType === undefined ? undefined : sources?.get(sourceType);
	const componentOptions = [...(byComponent?.keys() ?? [])];
	const sourceComponent = pick(componentOptions, chosen.component);
	const attributeOptions =
		sourceComponent === undefined
			? []
			: (byComponent?.get(sourceComponent) ?? []);
	const sourceAttribute = pick(attributeOptions, chosen.attribute);
	const steps =
		indexData === undefined ||
		sourceType === undefined ||
		sourceComponent === undefined ||
		sourceAttribute === undefined
			? undefined
			: own(
					own(own(indexData.series, sourceType), sourceAttribute),
					sourceComponent,
				);

	const source: SeriesAddress | undefined =
		sourceType === undefined ||
		sourceComponent === undefined ||
		sourceAttribute === undefined
			? undefined
			: {
					type: sourceType,
					attribute: sourceAttribute,
					component: sourceComponent,
				};
	const draftedWhole =
		drafted === undefined || source === undefined
			? undefined
			: seriesAt(drafted.values, source);
	const read = useQuery({
		...seriesQueryOptions({
			project,
			network: chosen.network,
			type: sourceType ?? "",
			attribute: sourceAttribute ?? "",
			component: sourceComponent ?? "",
			version: indexData?.version_id ?? "",
			steps: steps ?? 0,
		}),
		enabled: steps !== undefined && draftedWhole === undefined,
	});
	const readData = read.isSuccess ? read.data : undefined;
	const description = useQuery({
		...getGetFrameworkComponentTypeQueryOptions(framework, sourceType ?? ""),
		enabled: framework !== "" && sourceType !== undefined,
	});
	const descriptionData = description.isSuccess ? description.data : undefined;
	const sourceField =
		descriptionData === undefined || sourceAttribute === undefined
			? undefined
			: (descriptionData.fields.find((each) => each.name === sourceAttribute) ??
				familyMember(descriptionData, sourceAttribute)?.field);
	const sourceUnit = sourceField?.unit;
	const fieldUnreadable = description.isSuccess && sourceField === undefined;

	const sourceData = useMemo(() => {
		if (drafted === undefined || source === undefined) return readData;
		const held =
			seriesAt(drafted.values, source) !== undefined ||
			seriesAt(drafted.changes, source) !== undefined;
		if (!held) return readData;
		const shown = seriesWithDraft(drafted, source, readData?.values);
		return shown === undefined
			? undefined
			: { timesteps: readData?.timesteps ?? timesteps, values: shown };
	}, [drafted, source, readData, timesteps]);

	const sourceLabels = sourceData?.timesteps;
	const differs =
		sourceLabels !== undefined &&
		axisDifference(timesteps, sourceLabels) !== undefined;
	const fit = useMemo(
		() =>
			sourceData === undefined || !differs
				? undefined
				: fitSeries(
						sourceData.timesteps,
						sourceData.values,
						axis,
						{
							years: chosen.years,
							between: chosen.between,
							finer: chosen.finer,
						},
						chosen.network,
					),
		[
			sourceData,
			differs,
			axis,
			chosen.years,
			chosen.between,
			chosen.finer,
			chosen.network,
		],
	);
	const fitted = fit !== undefined && "columns" in fit ? fit : undefined;
	const column = fitted?.columns[0];
	const good = column !== undefined && "values" in column ? column : undefined;
	const fitProblem =
		fit === undefined
			? undefined
			: "problem" in fit
				? fit.problem
				: column !== undefined && "problem" in column
					? column.problem
					: undefined;
	const values: readonly ExtendedFloat[] | undefined = differs
		? good?.values
		: sourceData?.values.length === timesteps.length
			? sourceData.values
			: undefined;

	const options = [
		{ value: network, label: t`${network} (this network)`, difference: "" },
		...(listed.data?.items ?? [])
			.filter((each) => each.name !== network)
			.map((each) => ({
				value: each.name,
				label: each.name,
				difference: axisDifference(timesteps, each.timesteps ?? []) ?? "",
			})),
	];
	const touched = changedSeries(seriesPart(record)).some(
		(each) =>
			each.type === address.type &&
			each.attribute === attribute &&
			each.component === component,
	);
	const changes = changeCount(record) + (touched ? 0 : 1);
	const none =
		sources !== undefined && sources.size === 0
			? chosen.any
				? same
					? t`${network} holds no other series to copy.`
					: t`${chosen.network} holds no series to copy.`
				: same
					? t`${network} holds no other ${attribute} series.`
					: t`${chosen.network} holds no ${attribute} series.`
			: undefined;
	const refused = refusedAt === chosen;
	const chartSeries = useMemo(
		() =>
			values === undefined
				? []
				: [
						{
							label:
								axis.kind === "dated"
									? t`Copied, ${resolution(axis.step)}`
									: t`Copied`,
							saved: Float64Array.from(values, Number),
						},
					],
		[values, axis, t],
	);

	return (
		<form
			noValidate
			className="grid min-w-0 gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
		>
			<DialogHeader>
				<DialogTitle>{t`Copy from another series`}</DialogTitle>
				<DialogDescription>
					{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
					{onTake === undefined ? (
						<Trans>
							Into <span className="font-mono">{attribute}</span> of{" "}
							<span className="font-mono">{componentName}</span>, in the draft.
						</Trans>
					) : (
						<Trans>
							Into <span className="font-mono">{attribute}</span> of{" "}
							<span className="font-mono">{componentName}</span>, in the form.
						</Trans>
					)}
					{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
				</DialogDescription>
			</DialogHeader>
			{listed.isError && (
				<QueryAlert
					error={listed.error}
					fallback={t`Could not read the project's networks.`}
					onRetry={() => void listed.refetch()}
				/>
			)}
			<SourceSelect
				label={t`Network`}
				value={chosen.network}
				disabled={submitting}
				options={options}
				onChange={(next) => form.setFieldValue("network", next)}
			/>
			<div className="flex items-center gap-2">
				<Label className="gap-2 font-normal">
					<Checkbox
						checked={chosen.any}
						disabled={submitting}
						onCheckedChange={(next) => form.setFieldValue("any", next)}
					/>
					{t`Any attribute`}
				</Label>
			</div>
			{index.isError ? (
				<QueryAlert
					error={index.error}
					fallback={t`Could not read the network's series.`}
					onRetry={() => void index.refetch()}
				/>
			) : index.isPending ? (
				<Skeleton className="h-14 w-full" />
			) : none !== undefined ? (
				<p className="m-0 text-sm text-foreground-secondary">{none}</p>
			) : (
				<div className="grid gap-3 sm:grid-cols-2 sm:[&:has(>:nth-child(3))]:grid-cols-3">
					<SourceSelect
						label={t`Component type`}
						value={sourceType}
						disabled={submitting}
						options={typeOptions.map((each) => ({
							value: each,
							label: typeLabel(each),
						}))}
						onChange={(next) => form.setFieldValue("type", next)}
					/>
					<SourceSelect
						label={t`Component`}
						value={sourceComponent}
						disabled={submitting}
						options={componentOptions.map((each) => ({
							value: each,
							label: each,
						}))}
						onChange={(next) => form.setFieldValue("component", next)}
					/>
					{chosen.any && (
						<SourceSelect
							label={t`Attribute`}
							value={sourceAttribute}
							disabled={submitting}
							options={attributeOptions.map((each) => ({
								value: each,
								label: each,
							}))}
							onChange={(next) => form.setFieldValue("attribute", next)}
						/>
					)}
				</div>
			)}
			{sourceAttribute !== undefined &&
				sourceUnit !== undefined &&
				sourceUnit !== unit && (
					<div
						role="status"
						className="flex flex-col gap-0.5 rounded-lg border border-warning-accent/35 bg-warning-accent/10 px-3 py-2.5 text-sm"
					>
						<span className="font-semibold">
							{sourceUnit === null
								? t`No unit into ${unit}`
								: unit === null
									? t`${sourceUnit} into no unit`
									: t`${sourceUnit} into ${unit}`}
						</span>
						<span className="text-foreground-secondary">
							{t`Copied as they are, with no conversion.`}
						</span>
					</div>
				)}
			{sourceNetwork.isError && (
				<QueryAlert
					error={sourceNetwork.error}
					fallback={t`Could not read the source network.`}
					onRetry={() => void sourceNetwork.refetch()}
				/>
			)}
			{description.isError && (
				<QueryAlert
					error={description.error}
					fallback={t`Could not read the source's field.`}
					onRetry={() => void description.refetch()}
				/>
			)}
			{fieldUnreadable && (
				<p role="alert" className="m-0 text-sm text-destructive">
					{t`Could not read the unit of ${sourceAttribute}.`}
				</p>
			)}
			{sourceComponent !== undefined && sourceAttribute !== undefined && (
				<div className="grid gap-2">
					<p className="m-0 text-sm font-medium text-foreground-secondary">
						{sourceUnit
							? t`Source · ${sourceComponent} · ${sourceAttribute} (${sourceUnit})`
							: t`Source · ${sourceComponent} · ${sourceAttribute}`}
					</p>
					{read.isError ? (
						<QueryAlert
							error={read.error}
							fallback={t`Could not read the series.`}
							onRetry={() => void read.refetch()}
						/>
					) : sourceData === undefined ? (
						<Skeleton className="h-14 w-full" />
					) : (
						<SeriesPanelStatistics
							withLength
							className="max-sm:grid-cols-3 max-sm:*:last:col-span-2"
							statistics={seriesStatistics(sourceData.values)}
						/>
					)}
				</div>
			)}
			{fitProblem !== undefined && (
				<p role="alert" className="m-0 text-sm text-destructive">
					{fitProblem}
				</p>
			)}
			{sourceData !== undefined &&
				values === undefined &&
				fitProblem === undefined &&
				!differs && (
					<p role="alert" className="m-0 text-sm text-destructive">
						{t`The series does not run along this network's time axis.`}
					</p>
				)}
			{fitted !== undefined && (
				<FitSection
					disabled={submitting}
					fit={fitted}
					notes={fitSummary(fitted, good)}
					onYearsChange={(next) => form.setFieldValue("years", next)}
					onBetweenChange={(next) => form.setFieldValue("between", next)}
					onFinerChange={(next) => form.setFieldValue("finer", next)}
				/>
			)}
			{values !== undefined && (
				<SeriesChart
					title={t`The copied series`}
					unit={unit}
					labels={timesteps}
					series={chartSeries}
					compact
					height={110}
				/>
			)}
			{refused && (
				<p role="alert" className="m-0 text-sm text-destructive">
					{t`The copy was not saved to your draft. Try again once the draft is up to date.`}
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
					disabled={submitting}
					onClick={onDone}
				>
					{t`Cancel`}
				</Button>
				<Button
					type="submit"
					size="lg"
					disabled={
						values === undefined || sourceField === undefined || submitting
					}
				>
					{onTake === undefined
						? t`Copy into the draft`
						: t`Copy into the form`}
				</Button>
			</DialogFooter>
		</form>
	);
}

function QueryAlert({
	error,
	fallback,
	onRetry,
}: {
	error: unknown;
	fallback: string;
	onRetry: () => void;
}) {
	const { t } = useLingui();
	return (
		<div
			role="alert"
			className="flex items-center gap-2.5 rounded-lg border border-destructive/35 bg-destructive/5 px-3 py-2.5 text-sm"
		>
			<span className="min-w-0 flex-1 text-destructive">
				{problemOf(error)?.detail ?? fallback}
			</span>
			<Button type="button" variant="outline" size="sm" onClick={onRetry}>
				{t`Try again`}
			</Button>
		</div>
	);
}

function SourceSelect({
	label,
	value,
	options,
	disabled,
	onChange,
}: {
	label: string;
	value: string | undefined;
	options: { value: string; label: string; difference?: string }[];
	disabled: boolean;
	onChange: (next: string) => void;
}) {
	const id = useId();
	return (
		<div className="grid gap-1">
			<Label htmlFor={id} className="text-xs text-foreground-secondary">
				{label}
			</Label>
			<Select
				value={value ?? null}
				disabled={disabled || options.length === 0}
				onValueChange={(next) => {
					if (next !== null) onChange(next);
				}}
				items={options}
			>
				<SelectTrigger id={id} className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{options.map((each) => (
						<SelectItem key={each.value} value={each.value}>
							{each.label}
							{each.difference && (
								<span className="ms-auto ps-4 text-muted-foreground text-xs">
									{each.difference}
								</span>
							)}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}
