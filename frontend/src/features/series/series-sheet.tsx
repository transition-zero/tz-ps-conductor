import {
	CaretDownIcon,
	CopyIcon,
	DownloadSimpleIcon,
	FileCsvIcon,
	TableIcon,
	TrashIcon,
	UploadSimpleIcon,
} from "@phosphor-icons/react";
import {
	type UseQueryResult,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { displayValue } from "#/features/components/format-value";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { Mono } from "#/features/networks/time-axis-fields";
import { LineChart } from "#/lib/chart/line-chart";
import { formatCount, formatNumber, plural } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkSeriesItem } from "#/sdk/generated/model/networkSeriesItem";
import {
	getGetNetworkQueryOptions,
	useDeleteNetworkSeriesItem,
} from "#/sdk/generated/networks/networks";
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
import { type SeriesAddress, seriesQueryOptions } from "./series-read";
import { Statistics } from "./series-statistics";
import { ifMatch, settle } from "./series-write";
import { isReadOnly, ReadOnlyBadge, ShownVersion } from "./shown-version";
import { UploadSeriesDialog } from "./upload-series-dialog";
import {
	DownloadAllButton,
	saveCsv,
	UploadAllButton,
	type WideTemplate,
	wideTemplate,
} from "./wide-series-actions";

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

type PanelProps = Omit<SeriesSheetProps, "target" | "onOpenChange"> & {
	target: SeriesTarget;
	onClose: () => void;
};

function SeriesPanel(props: PanelProps) {
	const { network, target, held } = props;
	const current = useQuery(
		getGetNetworkQueryOptions(network.project, network.name),
	);
	if (!target.field.is_output && current.data === undefined) {
		return (
			<>
				<PanelHeader
					network={network}
					field={target.field}
					component={target.component}
					held={held !== undefined}
				/>
				<div className="p-4">
					{current.isError ? (
						<Alert variant="destructive">
							<AlertTitle>Could not read the network.</AlertTitle>
							<AlertDescription>
								{readProblem(current.error)?.detail ?? "Try again later."}
							</AlertDescription>
						</Alert>
					) : (
						<Skeleton className="h-16 w-full" />
					)}
				</div>
			</>
		);
	}
	return isReadOnly(
		target.field,
		network.version_id,
		current.data?.version_id,
	) ? (
		<ReadOnlyPanel {...props} />
	) : (
		<EditablePanel {...props} />
	);
}

function PanelHeader({
	network,
	field,
	component,
	held,
	readOnly = false,
}: {
	network: Network;
	field: FieldDescription;
	component: string;
	held: boolean;
	readOnly?: boolean;
}) {
	return (
		<SheetHeader className="border-b">
			<div className="flex items-center gap-2 pr-8">
				<SheetTitle className="font-normal">
					<Mono>{component}</Mono>
					{" · "}
					<Mono>{field.name}</Mono>
				</SheetTitle>
				{held && <Badge variant="outline">series</Badge>}
				{readOnly && <ReadOnlyBadge />}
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
			{readOnly && network.version_id != null && (
				<p className="text-muted-foreground text-sm">
					<ShownVersion
						project={network.project}
						network={network.name}
						versionId={network.version_id}
					/>
				</p>
			)}
		</SheetHeader>
	);
}

function ReadOnlyPanel({
	network,
	type,
	target: { field, component },
	held,
}: PanelProps) {
	const version = network.version_id ?? undefined;
	const series = useQuery({
		...seriesQueryOptions(
			{
				project: network.project,
				network: network.name,
				type,
				attribute: field.name,
				component,
				version,
			},
			field.is_output,
		),
		enabled: held !== undefined,
	});
	return (
		<>
			<PanelHeader
				network={network}
				field={field}
				component={component}
				held={held !== undefined}
				readOnly
			/>
			<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
				<SeriesValues
					held={held}
					component={component}
					attribute={field.name}
					series={series}
				/>
				<Section title="Download">
					<div className="flex flex-wrap gap-2">
						{held !== undefined && (
							<DownloadSeriesButton
								component={component}
								field={field}
								series={series.data}
							/>
						)}
						{version !== undefined && field.series_support !== "none" && (
							<Link
								to="/projects/$project/networks/$name/components/$type/series/$attribute"
								params={{
									project: network.project,
									name: network.name,
									type,
									attribute: field.name,
								}}
								search={{ version }}
								className={buttonVariants({ variant: "outline", size: "sm" })}
							>
								<TableIcon data-icon="inline-start" />
								Open in grid
							</Link>
						)}
					</div>
				</Section>
			</div>
		</>
	);
}

function SeriesValues({
	held,
	component,
	attribute,
	series,
}: {
	held: number | undefined;
	component: string;
	attribute: string;
	series: UseQueryResult<NetworkSeriesItem>;
}) {
	if (held === undefined) {
		return (
			<p className="text-sm">
				<span className="font-medium">No series held.</span>{" "}
				<span className="text-muted-foreground">
					{component} uses one value for every timestep.
				</span>
			</p>
		);
	}
	if (series.isError) {
		return (
			<Alert variant="destructive">
				<AlertTitle>Could not read the series.</AlertTitle>
				<AlertDescription>
					{readProblem(series.error)?.detail ?? "Try again later."}
				</AlertDescription>
			</Alert>
		);
	}
	if (series.data === undefined) {
		return <Skeleton className="h-16 w-full" />;
	}
	return (
		<>
			<Statistics values={series.data.values} />
			<LineChart
				labels={series.data.timesteps}
				values={series.data.values}
				label={`${attribute} of ${component} over time`}
			/>
			<ValuesPreview
				labels={series.data.timesteps}
				values={series.data.values}
			/>
		</>
	);
}

function DownloadSeriesButton({
	component,
	field,
	series,
}: {
	component: string;
	field: FieldDescription;
	series: NetworkSeriesItem | undefined;
}) {
	return (
		<Button
			variant="outline"
			size="sm"
			disabled={series === undefined}
			onClick={() =>
				series &&
				saveCsv(
					`${component}-${field.name}.csv`,
					writeSeriesCsv(
						seriesHeader(field.name, field.unit),
						series.timesteps,
						series.values,
					),
				)
			}
		>
			<DownloadSimpleIcon data-icon="inline-start" />
			Download CSV
		</Button>
	);
}

function EditablePanel({
	network,
	type,
	componentType,
	target: { field, component, value },
	held,
	onClose,
}: PanelProps) {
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
	const [copying, setCopying] = useState(false);
	const writable =
		labels.length > 0 && (held === undefined || series.data !== undefined);
	const heldSeries = held === undefined ? undefined : series.data;
	const rows = useQuery(
		componentRowsQueryOptions(network.project, network.name, type),
	);
	const components = rows.data?.items.map((row) => row.name);
	return (
		<>
			<PanelHeader
				network={network}
				field={field}
				component={component}
				held={held !== undefined}
			/>
			<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
				<SeriesValues
					held={held}
					component={component}
					attribute={field.name}
					series={series}
				/>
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
						<UploadAllButton
							network={network}
							type={type}
							componentType={componentType}
							field={field}
							components={components}
						/>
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
							<DownloadSeriesButton
								component={component}
								field={field}
								series={series.data}
							/>
						)}
						<DownloadAllButton
							network={network}
							type={type}
							field={field}
							components={components}
						/>
						<TemplateMenu
							header={header}
							labels={labels}
							attribute={field.name}
							component={component}
							componentType={componentType}
							wide={
								components === undefined
									? undefined
									: wideTemplate(type, field, components)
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
	wide: WideTemplate | undefined;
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
			const problem = readProblem(error);
			const slug = problem === undefined ? undefined : problemSlug(problem);
			if (slug === "precondition-failed" || slug === "version-conflict") {
				await settle(queryClient, { project, name: network });
			}
			toast.error(problem?.detail ?? "Could not remove the series.");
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
