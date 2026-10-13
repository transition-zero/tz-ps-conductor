import { WarningIcon } from "@phosphor-icons/react";
import { useStore } from "@tanstack/react-form";
import { skipToken, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { typeMaps, typeNameOf } from "#/features/components/type-label";
import { useAppForm } from "#/features/forms/app-form";
import { readProblem } from "#/features/forms/problem";
import { Mono } from "#/features/networks/time-axis-fields";
import { shortId } from "#/lib/short-id";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkSeriesItem } from "#/sdk/generated/model/networkSeriesItem";
import {
	getGetNetworkSeriesIndexQueryOptions,
	getListNetworksQueryOptions,
} from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import {
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Field, FieldLabel } from "#/ui/components/field";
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

interface CopySeriesDialogProps {
	network: Network;
	address: SeriesAddress;
	unit: string | null;
	// The series as held, or undefined where the field has none.
	held: NetworkSeriesItem | undefined;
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
	version: VersionText;
}

interface NetworkOption {
	value: string;
	label: string;
	// Why it cannot be copied from, or undefined where it can.
	reason: string | undefined;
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
			reason: undefined,
		},
		...others.map(({ name, timesteps }) => ({
			value: name,
			label: name,
			reason: axisDifference(axis, timesteps ?? []),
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
		version: { title: "", description: "" },
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: async ({ value }) => {
			if (source === undefined || values === undefined) {
				return;
			}
			onSubmittingChange(true);
			try {
				const outcome = await save(values, value.version);
				if (outcome === "unchanged") {
					toast(
						`Nothing to save: ${attribute} of ${component} holds these values already.`,
					);
				} else if (outcome === "saved") {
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
	const values =
		series.data !== undefined && series.data.values.length === labels.length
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
							: `Copied from ${source.attribute} of ${source.component} in ${source.network}, version ${shortId(series.data.version_id)}.`,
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
					Into <Mono>{attribute}</Mono> of <Mono>{component}</Mono>, as a new
					version of {name}. The source must share this network's time axis.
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
							<SelectItem
								key={option.value}
								value={option.value}
								disabled={option.reason !== undefined}
							>
								{option.label}
								{option.reason !== undefined && (
									<span className="ms-auto ps-4 text-muted-foreground text-xs">
										{option.reason}
									</span>
								)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</Field>
			{sources !== undefined && sources.size === 0 ? (
				<p className="text-muted-foreground text-sm">
					{chosen.network === name
						? `${name} holds no other series to copy.`
						: `${chosen.network} holds no series to copy.`}
				</p>
			) : (
				<div className="grid gap-2">
					<div className="grid gap-3 sm:grid-cols-3">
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
						{select(
							"attribute",
							"Attribute",
							sourceAttribute,
							attributeOptions.map((option) => ({
								value: option,
								label: option,
							})),
						)}
					</div>
					<p className="text-muted-foreground text-xs">
						Only attributes that hold a series on the chosen component are
						listed.
					</p>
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
						<Statistics values={series.data.values} />
					)}
				</div>
			)}
			<VersionTextFields
				form={form}
				fields="version"
				idPrefix="copy-series"
				auto={auto}
				refusal={refusal}
				onEdit={clear}
			/>
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
					<SaveFooter
						submitting={submitting}
						ready={values !== undefined}
						onCancel={onDone}
					/>
				)}
			</form.Subscribe>
		</form>
	);
}
