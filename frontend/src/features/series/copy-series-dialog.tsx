import { WarningIcon } from "@phosphor-icons/react";
import { useStore } from "@tanstack/react-form";
import { skipToken, useQuery } from "@tanstack/react-query";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSeriesItem } from "@tz-ps-conductor/sdk/generated/model/networkSeriesItem";
import {
	getGetNetworkSeriesIndexQueryOptions,
	getListNetworksQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { typeMaps, typeNameOf } from "#/features/components/type-label";
import { useAppForm } from "#/features/forms/app-form";
import { readProblem } from "#/features/forms/problem";
import { Mono } from "#/features/networks/time-axis-fields";
import { shortId } from "#/lib/short-id";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Checkbox } from "#/ui/components/checkbox";
import {
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Field, FieldLabel } from "#/ui/components/field";
import { Label } from "#/ui/components/label";
import { SectionLabel } from "#/ui/components/page-header";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { Skeleton } from "#/ui/components/skeleton";
import { axisDifference, copySources, pick } from "./copy-source";
import {
	type Between,
	type Finer,
	fitSeries,
	fitSummary,
	readAxis,
	type YearMatch,
} from "./fit";
import { FitSection } from "./fit-section";
import {
	readSeries,
	type SeriesAddress,
	seriesQueryOptions,
} from "./series-read";
import {
	SaveFooter,
	SaveProblems,
	SeriesWriteDialog,
	useSeriesSave,
	type VersionText,
	VersionTextFields,
} from "./series-save";
import { Statistics } from "./series-statistics";
import { trackSeriesWritten } from "./track-series";

interface CopySeriesDialogProps {
	network: Network;
	address: SeriesAddress;
	unit: string | null;
	// The series as held, or undefined where the field has none.
	held: NetworkSeriesItem | undefined;
	// Where given, the copy goes into the draft instead of a new version.
	intoDraft?: (values: ExtendedFloat[]) => void;
	// Where given, the copy goes back to the form that opened the dialog, which shows
	// it, so nothing is written or announced.
	intoForm?: (values: ExtendedFloat[]) => void;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function CopySeriesDialog({
	open,
	onOpenChange,
	...props
}: CopySeriesDialogProps) {
	return (
		<SeriesWriteDialog
			open={open}
			onOpenChange={onOpenChange}
			className="sm:max-w-xl"
		>
			{(body) => <CopySeries {...props} {...body} />}
		</SeriesWriteDialog>
	);
}

interface CopyValues {
	network: string;
	type: string;
	component: string;
	attribute: string;
	anyAttribute: boolean;
	version: VersionText;
}

interface NetworkOption {
	value: string;
	label: string;
	// How its axis differs, so that its series are fitted; undefined where it is the same.
	difference: string | undefined;
}

function networkOptions(
	current: Network,
	listed: readonly Network[] | undefined,
): NetworkOption[] {
	const axis = current.timesteps ?? [];
	const others = (listed ?? []).filter(({ name }) => name !== current.name);
	return [
		{
			value: current.name,
			label: `${current.name} (this network)`,
			difference: undefined,
		},
		...others.map(({ name, timesteps }) => ({
			value: name,
			label: name,
			difference: axisDifference(axis, timesteps ?? []),
		})),
	];
}

function unitWords(unit: string | null): string {
	return unit === null ? "has no unit" : `is in ${unit}`;
}

function CopySeries({
	network,
	address,
	unit,
	held,
	intoDraft,
	intoForm,
	onSubmittingChange,
	onDone,
}: Omit<CopySeriesDialogProps, "open" | "onOpenChange"> & {
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { project, network: name, type, attribute, component } = address;
	const labels = network.timesteps ?? [];
	const { save, reload, stale, refusal, clear } = useSeriesSave({
		network,
		address,
		held,
	});
	const listed = useQuery(getListNetworksQueryOptions(project));
	const options = networkOptions(network, listed.data?.items);

	const defaultValues: CopyValues = {
		network: name,
		type,
		component: "",
		attribute,
		anyAttribute: false,
		version: { title: "", description: "" },
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: async ({ value }) => {
			if (source === undefined || values === undefined) {
				return;
			}
			if (intoForm !== undefined) {
				intoForm(values);
				onDone();
				return;
			}
			if (intoDraft !== undefined) {
				intoDraft(values);
				toast.success(
					`Copied ${source.attribute} of ${source.component} into ${attribute} of ${component} in the draft.`,
				);
				onDone();
				return;
			}
			onSubmittingChange(true);
			try {
				const outcome = await save(values, value.version);
				if (outcome === "unchanged") {
					toast("Nothing changed.");
				} else if (outcome === "saved") {
					trackSeriesWritten("series_edited", [type]);
					toast.success(
						`Copied ${source.attribute} of ${source.component} into ${attribute} of ${component}.`,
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

	const chosen = useStore(form.store, (state) => state.values);
	const sourceNetwork =
		chosen.network === name
			? network
			: listed.data?.items.find((item) => item.name === chosen.network);
	const index = useQuery(
		getGetNetworkSeriesIndexQueryOptions(project, chosen.network),
	);
	const sources =
		index.data === undefined
			? undefined
			: copySources(
					index.data.series,
					chosen.network === name ? { type, attribute, component } : undefined,
					chosen.anyAttribute ? undefined : attribute,
				);
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(
			sourceNetwork?.framework ?? "",
		),
		enabled: sourceNetwork !== undefined,
	});
	const typeNames = typeMaps(types.data?.items ?? []).names;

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
	const source: SeriesAddress | undefined =
		sourceType === undefined ||
		sourceComponent === undefined ||
		sourceAttribute === undefined
			? undefined
			: {
					project,
					network: chosen.network,
					type: sourceType,
					component: sourceComponent,
					attribute: sourceAttribute,
				};

	const series = useQuery({
		queryKey:
			source === undefined
				? ["series-copy-source"]
				: seriesQueryOptions(source).queryKey,
		queryFn: source === undefined ? skipToken : () => readSeries(source),
	});
	const description = useQuery({
		...getGetFrameworkComponentTypeQueryOptions(
			sourceNetwork?.framework ?? "",
			sourceType ?? "",
		),
		enabled: sourceNetwork !== undefined && sourceType !== undefined,
	});
	const sourceField = description.data?.fields.find(
		(field) => field.name === sourceAttribute,
	);
	const [years, setYears] = useState<YearMatch>("calendar");
	const [between, setBetween] = useState<Between>("line");
	const [finer, setFiner] = useState<Finer>("mean");
	const sourceLabels = series.data?.timesteps;
	const differs =
		sourceLabels !== undefined &&
		axisDifference(labels, sourceLabels) !== undefined;
	const fit = useMemo(
		() =>
			series.data === undefined || !differs
				? undefined
				: fitSeries(
						series.data.timesteps,
						series.data.values,
						readAxis(labels),
						{ years, between, finer },
						chosen.network,
					),
		[series.data, differs, labels, years, between, finer, chosen.network],
	);
	const fitted = fit !== undefined && "columns" in fit ? fit : undefined;
	const fittedColumn = fitted?.columns[0];
	const fitProblem =
		fit === undefined
			? undefined
			: "problem" in fit
				? fit.problem
				: fittedColumn !== undefined && "problem" in fittedColumn
					? fittedColumn.problem
					: undefined;
	const values = differs
		? fittedColumn !== undefined && "values" in fittedColumn
			? fittedColumn.values
			: undefined
		: series.data !== undefined && series.data.values.length === labels.length
			? series.data.values
			: undefined;

	const auto =
		source === undefined
			? { title: "", description: "" }
			: {
					title: `Copy ${source.attribute} of ${source.component} into ${attribute} of ${component}`,
					description:
						series.data === undefined
							? ""
							: [
									`Copied from ${source.attribute} of ${source.component} in ${source.network}, version ${shortId(series.data.version_id)}.`,
									...(fitted !== undefined &&
									fittedColumn !== undefined &&
									"values" in fittedColumn
										? fitSummary(fitted, fittedColumn)
										: []),
								].join(" "),
				};

	const select = (
		field: "type" | "component" | "attribute",
		label: string,
		value: string | undefined,
		items: { value: string; label: string }[],
	) => (
		<Field>
			<FieldLabel htmlFor={`copy-series-${field}`}>{label}</FieldLabel>
			<Select
				value={value ?? null}
				onValueChange={(next) => {
					if (next !== null) {
						form.setFieldValue(field, next);
					}
				}}
				items={items}
				disabled={items.length === 0}
			>
				<SelectTrigger id={`copy-series-${field}`} className="w-full">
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
		</Field>
	);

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
				<DialogTitle>Copy from another series</DialogTitle>
				<DialogDescription>
					Into <Mono>{attribute}</Mono> of <Mono>{component}</Mono>,{" "}
					{intoForm !== undefined
						? "for the component you are adding."
						: intoDraft === undefined
							? `as a new version of ${name}.`
							: "in the draft."}
				</DialogDescription>
			</DialogHeader>
			<SaveProblems
				name={name}
				stale={stale}
				onReload={() => void reload()}
				refusal={refusal.form}
			/>
			<Field>
				<FieldLabel htmlFor="copy-series-network">Network</FieldLabel>
				<Select
					value={chosen.network}
					onValueChange={(next) => {
						if (next !== null) {
							form.setFieldValue("network", next);
						}
					}}
					items={options}
				>
					<SelectTrigger id="copy-series-network" className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{options.map((option) => (
							<SelectItem key={option.value} value={option.value}>
								{option.label}
								{option.difference !== undefined && (
									<span className="ms-auto ps-4 text-muted-foreground text-xs">
										{option.difference}
									</span>
								)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</Field>
			<div className="flex items-center gap-2">
				<Checkbox
					id="copy-series-any"
					checked={chosen.anyAttribute}
					onCheckedChange={(next) =>
						form.setFieldValue("anyAttribute", next === true)
					}
				/>
				<Label htmlFor="copy-series-any" className="font-normal">
					Any attribute
				</Label>
			</div>
			{sources !== undefined && sources.size === 0 ? (
				<p className="text-muted-foreground text-sm">
					{chosen.anyAttribute
						? chosen.network === name
							? `${name} holds no other series to copy.`
							: `${chosen.network} holds no series to copy.`
						: chosen.network === name
							? `${name} holds no other ${attribute} series.`
							: `${chosen.network} holds no ${attribute} series.`}
				</p>
			) : (
				<div className="grid gap-2">
					<div className="grid gap-3 sm:grid-cols-2 sm:[&:has(>:nth-child(3))]:grid-cols-3">
						{select(
							"type",
							"Component type",
							sourceType,
							typeOptions.map((token) => ({
								value: token,
								label: typeNameOf(typeNames, token),
							})),
						)}
						{select(
							"component",
							"Component",
							sourceComponent,
							componentOptions.map((option) => ({
								value: option,
								label: option,
							})),
						)}
						{chosen.anyAttribute &&
							select(
								"attribute",
								"Attribute",
								sourceAttribute,
								attributeOptions.map((option) => ({
									value: option,
									label: option,
								})),
							)}
					</div>
					{chosen.anyAttribute && (
						<p className="text-muted-foreground text-xs">
							Only attributes that hold a series on the chosen component are
							listed.
						</p>
					)}
				</div>
			)}
			{source !== undefined &&
				sourceField !== undefined &&
				sourceField.unit !== unit && (
					<Alert>
						<WarningIcon />
						<AlertTitle>
							{sourceField.unit ?? "No unit"} into {unit ?? "no unit"}
						</AlertTitle>
						<AlertDescription>
							{source.attribute} of {source.component}{" "}
							{unitWords(sourceField.unit)}; {attribute} {unitWords(unit)}. The
							values are copied as they are, with no conversion.
						</AlertDescription>
					</Alert>
				)}
			{source !== undefined && (
				<div className="grid gap-2">
					<SectionLabel>
						Source · {source.component} · {source.attribute}
						{sourceField?.unit ? ` (${sourceField.unit})` : ""}
					</SectionLabel>
					{series.isError ? (
						<Alert variant="destructive">
							<AlertTitle>Could not read the series.</AlertTitle>
							<AlertDescription>
								{readProblem(series.error)?.detail ?? "Try again later."}
							</AlertDescription>
						</Alert>
					) : series.data === undefined ? (
						<Skeleton className="h-14 w-full" />
					) : (
						<Statistics values={values ?? series.data.values} />
					)}
				</div>
			)}
			{fitProblem !== undefined && (
				<Alert variant="destructive">
					<AlertTitle>Could not fit the series.</AlertTitle>
					<AlertDescription>{fitProblem}</AlertDescription>
				</Alert>
			)}
			{fitted !== undefined && (
				<FitSection
					idPrefix="copy-series"
					fit={fitted}
					notes={fitSummary(
						fitted,
						fittedColumn !== undefined && "values" in fittedColumn
							? fittedColumn
							: undefined,
					)}
					onYearsChange={setYears}
					onBetweenChange={setBetween}
					onFinerChange={setFiner}
				/>
			)}
			{intoDraft === undefined && intoForm === undefined && (
				<VersionTextFields
					form={form}
					fields="version"
					idPrefix="copy-series"
					auto={auto}
					refusal={refusal}
					onEdit={clear}
				/>
			)}
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
					<SaveFooter
						submitting={submitting}
						ready={values !== undefined}
						onCancel={onDone}
						{...(intoDraft !== undefined && { label: "Copy into the draft" })}
						{...(intoForm !== undefined && { label: "Copy" })}
					/>
				)}
			</form.Subscribe>
		</form>
	);
}
