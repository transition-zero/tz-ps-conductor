import {
	CaretDownIcon,
	CopyIcon,
	DownloadSimpleIcon,
	FileCsvIcon,
	TableIcon,
	TrashIcon,
	UploadSimpleIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { displayValue } from "#/features/components/format-value";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import { typeLabel } from "#/features/components/type-label";
import { readProblem } from "#/features/forms/problem";
import { Mono } from "#/features/networks/time-axis-fields";
import { saveFile } from "#/features/runs/save-file";
import { formatCount, formatNumber, plural } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { Network } from "#/sdk/generated/model/network";
import { useDeleteNetworkSeriesItem } from "#/sdk/generated/networks/networks";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { Badge } from "#/ui/components/badge";
import { Button, buttonVariants } from "#/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import { SectionLabel } from "#/ui/components/page-header";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "#/ui/components/sheet";
import { Skeleton } from "#/ui/components/skeleton";
import { CopySeriesDialog } from "./copy-series-dialog";
import { seriesHeader, writeSeriesCsv, writeWideCsv } from "./csv";
import {
	attributeSeriesQueryOptions,
	type SeriesAddress,
	seriesQueryOptions,
} from "./series-read";
import { Statistics } from "./series-statistics";
import { ifMatch, settle } from "./series-write";
import { UploadSeriesDialog } from "./upload-series-dialog";
import { WideUploadDialog } from "./wide-upload-dialog";

// `value` is the component's static value for the field, unset as `undefined`.
export interface SeriesTarget {
	field: FieldDescription;
	component: string;
	value: unknown;
}

interface SeriesSheetProps {
	network: Network;
	type: string;
	componentType: string;
	target: SeriesTarget | undefined;
	// The series' length from the series index, or undefined where none is held.
	held: number | undefined;
	onOpenChange: (open: boolean) => void;
}

export function SeriesSheet({
	target,
	onOpenChange,
	...props
}: SeriesSheetProps) {
	return (
		<Sheet open={target !== undefined} onOpenChange={onOpenChange}>
			<SheetContent className="gap-0 data-[side=right]:sm:max-w-xl">
				{target !== undefined && (
					<SeriesPanel
						key={`${target.component}.${target.field.name}`}
						target={target}
						onClose={() => onOpenChange(false)}
						{...props}
					/>
				)}
			</SheetContent>
		</Sheet>
	);
}

function SeriesPanel({
	network,
	type,
	componentType,
	target: { field, component, value },
	held,
	onClose,
}: Omit<SeriesSheetProps, "target" | "onOpenChange"> & {
	target: SeriesTarget;
	onClose: () => void;
}) {
	const address: SeriesAddress = {
		project: network.project,
		network: network.name,
		type,
		attribute: field.name,
		component,
	};
	const series = useQuery({
		...seriesQueryOptions(address),
		enabled: held !== undefined,
	});
	const header = seriesHeader(field.name, field.unit);
	const labels = network.timesteps ?? [];
	const [uploading, setUploading] = useState(false);
	const [uploadingAll, setUploadingAll] = useState(false);
	const [copying, setCopying] = useState(false);
	const writable =
		labels.length > 0 && (held === undefined || series.data !== undefined);
	const heldSeries = held === undefined ? undefined : series.data;
	const queryClient = useQueryClient();
	const rows = useQuery(
		componentRowsQueryOptions(network.project, network.name, type),
	);
	const components = rows.data?.items.map((row) => row.name);
	const allName = `${type}-${field.name}`;

	const downloadAll = async (names: readonly string[]) => {
		try {
			const read = await queryClient.fetchQuery(
				attributeSeriesQueryOptions(
					{
						project: network.project,
						network: network.name,
						type,
						attribute: field.name,
					},
					names.length,
				),
			);
			saveCsv(
				`${allName}.csv`,
				writeWideCsv(
					names.map((name) => seriesHeader(name, field.unit)),
					read.timesteps,
					names.map((name) => read.series[name]),
				),
			);
		} catch (error) {
			toast.error(readProblem(error)?.detail ?? "Could not read the series.");
		}
	};

	return (
		<>
			<SheetHeader className="border-b">
				<div className="flex items-center gap-2 pr-8">
					<SheetTitle className="font-normal">
						<Mono>{component}</Mono>
						{" · "}
						<Mono>{field.name}</Mono>
					</SheetTitle>
					{held !== undefined && <Badge variant="outline">series</Badge>}
				</div>
				<SheetDescription>
					{[
						field.description,
						field.unit === null ? undefined : `Unit: ${field.unit}.`,
						`One value per timestep of ${network.name}.`,
					]
						.filter(Boolean)
						.join(" ")}
				</SheetDescription>
			</SheetHeader>
			<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
				{held === undefined ? (
					<p className="text-sm">
						<span className="font-medium">No series held.</span>{" "}
						<span className="text-muted-foreground">
							{component} uses one value for every timestep.
						</span>
					</p>
				) : series.isError ? (
					<Alert variant="destructive">
						<AlertTitle>Could not read the series.</AlertTitle>
						<AlertDescription>
							{readProblem(series.error)?.detail ?? "Try again later."}
						</AlertDescription>
					</Alert>
				) : series.data === undefined ? (
					<Skeleton className="h-16 w-full" />
				) : (
					<>
						<Statistics values={series.data.values} />
						<ValuesPreview
							labels={series.data.timesteps}
							values={series.data.values}
						/>
					</>
				)}
				<Section title="Change">
					<div className="flex flex-wrap gap-2">
						<Button
							variant="outline"
							size="sm"
							disabled={!writable}
							onClick={() => setUploading(true)}
						>
							<UploadSimpleIcon data-icon="inline-start" />
							Upload CSV…
						</Button>
						<Button
							variant="outline"
							size="sm"
							disabled={!writable}
							onClick={() => setCopying(true)}
						>
							<CopyIcon data-icon="inline-start" />
							Copy from…
						</Button>
						<Button
							variant="outline"
							size="sm"
							disabled={labels.length === 0 || components === undefined}
							onClick={() => setUploadingAll(true)}
						>
							<UploadSimpleIcon data-icon="inline-start" />
							Upload for all {typeLabel(type)}…
						</Button>
						<Link
							to="/projects/$project/networks/$name/components/$type/series/$attribute"
							params={{
								project: network.project,
								name: network.name,
								type,
								attribute: field.name,
							}}
							className={buttonVariants({ variant: "outline", size: "sm" })}
						>
							<TableIcon data-icon="inline-start" />
							Edit in grid
						</Link>
					</div>
					{labels.length === 0 && (
						<p className="text-muted-foreground text-xs">
							{network.name} has no time axis to upload or copy against.
						</p>
					)}
					<UploadSeriesDialog
						network={network}
						address={address}
						unit={field.unit}
						held={heldSeries}
						open={uploading}
						onOpenChange={setUploading}
					/>
					<WideUploadDialog
						network={network}
						type={type}
						componentType={componentType}
						field={field}
						open={uploadingAll}
						onOpenChange={setUploadingAll}
					/>
					<CopySeriesDialog
						network={network}
						address={address}
						unit={field.unit}
						held={heldSeries}
						open={copying}
						onOpenChange={setCopying}
					/>
				</Section>
				<Section title="Download">
					<div className="flex flex-wrap gap-2">
						{held !== undefined && (
							<Button
								variant="outline"
								size="sm"
								disabled={series.data === undefined}
								onClick={() =>
									series.data &&
									saveCsv(
										`${component}-${field.name}.csv`,
										writeSeriesCsv(
											header,
											series.data.timesteps,
											series.data.values,
										),
									)
								}
							>
								<DownloadSimpleIcon data-icon="inline-start" />
								Download CSV
							</Button>
						)}
						<Button
							variant="outline"
							size="sm"
							disabled={labels.length === 0 || components === undefined}
							onClick={() => components && void downloadAll(components)}
						>
							<DownloadSimpleIcon data-icon="inline-start" />
							Download all {typeLabel(type)}
						</Button>
						<TemplateMenu
							header={header}
							labels={labels}
							attribute={field.name}
							component={component}
							componentType={componentType}
							wide={
								components === undefined
									? undefined
									: {
											fileName: `${allName}-template.csv`,
											headers: components.map((name) =>
												seriesHeader(name, field.unit),
											),
										}
							}
						/>
					</div>
				</Section>
			</div>
			<div className="flex items-center justify-between gap-4 border-t p-4">
				<p className="text-muted-foreground text-sm">
					{fallbackSentence(field, value)}
				</p>
				{held !== undefined && (
					<RemoveSeries
						address={address}
						version={series.data?.version_id}
						onRemoved={onClose}
					/>
				)}
			</div>
		</>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="flex flex-col gap-2">
			<SectionLabel>{title}</SectionLabel>
			{children}
		</section>
	);
}

function fallbackSentence(field: FieldDescription, value: unknown): string {
	if (field.series_support === "required") {
		return `${field.name} takes a series only; it has no static value.`;
	}
	if (value !== undefined && value !== null) {
		return `Without a series, ${field.name} falls back to ${displayValue(value)}.`;
	}
	return field.default === null
		? `Without a series, ${field.name} has no value.`
		: `Without a series, ${field.name} falls back to ${displayValue(field.default)} (the default).`;
}

function saveCsv(fileName: string, text: string) {
	saveFile(fileName, new Blob([text], { type: "text/csv" }));
}

const HEAD = 3;
const TAIL = 2;

function ValuesPreview({
	labels,
	values,
}: {
	labels: readonly string[];
	values: readonly ExtendedFloat[];
}) {
	const rows = values.map((value, index) => ({
		label: labels[index] ?? "",
		value: typeof value === "number" ? formatNumber(value) : value,
	}));
	const hidden = rows.length - HEAD - TAIL;
	const head = hidden > 0 ? rows.slice(0, HEAD) : rows;
	const tail = hidden > 0 ? rows.slice(-TAIL) : [];
	const row = ({ label, value }: { label: string; value: string }) => (
		<li key={label} className="flex justify-between gap-4">
			<span>{label}</span>
			<span className="tabular-nums">{value}</span>
		</li>
	);
	return (
		<Section title="Values">
			<ul
				aria-label="Values"
				className="flex flex-col gap-1 font-mono text-[0.8rem]"
			>
				{head.map(row)}
				{hidden > 0 && (
					<li className="text-center text-muted-foreground">
						⋮ {formatCount(hidden)} more
					</li>
				)}
				{tail.map(row)}
			</ul>
		</Section>
	);
}

function TemplateMenu({
	header,
	labels,
	attribute,
	component,
	componentType,
	wide,
}: {
	header: string;
	labels: readonly string[];
	attribute: string;
	component: string;
	componentType: string;
	wide: { fileName: string; headers: string[] } | undefined;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button variant="outline" size="sm" disabled={labels.length === 0} />
				}
			>
				<FileCsvIcon data-icon="inline-start" />
				Download template
				<CaretDownIcon data-icon="inline-end" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-80">
				<DropdownMenuGroup>
					<DropdownMenuLabel>Templates</DropdownMenuLabel>
					<DropdownMenuItem
						className="flex-col items-start gap-0.5"
						onClick={() =>
							saveCsv(
								`${component}-${attribute}-template.csv`,
								writeSeriesCsv(header, labels),
							)
						}
					>
						<span>
							Template: <Mono>{`timestep,${header}`}</Mono> for {attribute} on{" "}
							{component}
						</span>
						<span className="text-muted-foreground text-xs">
							{plural(labels.length, "label")}, one empty value column
						</span>
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={wide === undefined}
						className="flex-col items-start gap-0.5"
						onClick={() =>
							wide && saveCsv(wide.fileName, writeWideCsv(wide.headers, labels))
						}
					>
						<span>
							Template: every {componentType}'s {attribute}
						</span>
						<span className="text-muted-foreground text-xs">
							{plural(labels.length, "label")}, one empty column per component,
							uploaded as one change
						</span>
					</DropdownMenuItem>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function RemoveSeries({
	address,
	version,
	onRemoved,
}: {
	address: SeriesAddress;
	version: string | undefined;
	onRemoved: () => void;
}) {
	const queryClient = useQueryClient();
	const [asking, setAsking] = useState(false);
	const remove = useDeleteNetworkSeriesItem({
		request: { headers: ifMatch(version) },
	});
	const { project, network, type, attribute, component } = address;

	const confirm = async () => {
		try {
			await remove.mutateAsync({
				project,
				name: network,
				type,
				attribute,
				componentName: component,
			});
		} catch (error) {
			setAsking(false);
			toast.error(readProblem(error)?.detail ?? "Could not remove the series.");
			return;
		}
		await settle(queryClient, { project, name: network });
		setAsking(false);
		toast.success(`Removed the ${attribute} series of ${component}.`);
		onRemoved();
	};

	return (
		<>
			<Button
				variant="destructive"
				size="sm"
				disabled={version === undefined}
				onClick={() => setAsking(true)}
			>
				<TrashIcon data-icon="inline-start" />
				Remove series
			</Button>
			<AlertDialog
				open={asking}
				onOpenChange={(open) => {
					if (!remove.isPending) {
						setAsking(open);
					}
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							Remove the {attribute} series of {component}?
						</AlertDialogTitle>
						<AlertDialogDescription>
							Saves a new version of {network} without it.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={remove.isPending}>
							Keep it
						</AlertDialogCancel>
						<Button
							variant="destructive"
							disabled={remove.isPending}
							onClick={() => void confirm()}
						>
							{remove.isPending ? "Removing…" : "Remove series"}
						</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
