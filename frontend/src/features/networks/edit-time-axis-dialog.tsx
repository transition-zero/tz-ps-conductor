import {
	CheckCircleIcon,
	PencilSimpleIcon,
	WarningIcon,
} from "@phosphor-icons/react";
import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { typeMaps, typeNameOf } from "#/features/components/type-label";
import { useAppForm } from "#/features/forms/app-form";
import { FieldMessage } from "#/features/forms/field-message";
import {
	type Problem,
	problemSlug,
	readProblem,
} from "#/features/forms/problem";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { formatCount, plural } from "#/lib/format-number";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkSeriesIndex } from "#/sdk/generated/model/networkSeriesIndex";
import {
	getGetNetworkQueryOptions,
	getGetNetworkSeriesIndexQueryKey,
	getGetNetworkSeriesIndexQueryOptions,
	getListNetworksQueryKey,
	useSliceNetworkTimesteps,
	useWriteNetworkTimesteps,
} from "#/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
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
import {
	Field,
	FieldError,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "#/ui/components/field";
import { SectionLabel } from "#/ui/components/page-header";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { Skeleton } from "#/ui/components/skeleton";
import { isNetworkQuery } from "./network-query";
import {
	defaultTimeAxis,
	Mono,
	TimeAxisFields,
	timeAxisTimesteps,
} from "./time-axis-fields";
import { spanOf } from "./timesteps";

interface HeldSeries {
	type: string;
	component: string;
	attribute: string;
}

function heldSeries(
	index: NetworkSeriesIndex,
	names: ReadonlyMap<string, string>,
): HeldSeries[] {
	return Object.entries(index.series).flatMap(([token, attributes]) =>
		Object.entries(attributes).flatMap(([attribute, components]) =>
			Object.keys(components).map((component) => ({
				type: typeNameOf(names, token),
				component,
				attribute,
			})),
		),
	);
}

// Located as `Type.component.attribute`; a component name may itself hold dots.
function seriesInTheWay(problem: Problem): HeldSeries[] {
	return (problem.errors ?? []).map(({ location }) => {
		const parts = location.split(".");
		return {
			type: parts[0] ?? location,
			component: parts.slice(1, -1).join("."),
			attribute: parts.length > 1 ? (parts[parts.length - 1] ?? "") : "",
		};
	});
}

async function settle(queryClient: QueryClient, network: Network) {
	await Promise.all([
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) =>
				isNetworkQuery(queryKey, network.project, network.name),
		}),
		queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(network.project),
		}),
	]);
}

const LISTED = 6;

function ifMatch(version: Network["version_id"]): Record<string, string> {
	return version ? { "If-Match": `"${version}"` } : {};
}

function AxisNow({ timesteps }: { timesteps: readonly string[] }) {
	const first = timesteps[0];
	const last = timesteps[timesteps.length - 1];
	if (first === undefined || last === undefined) {
		return <>Now no time axis.</>;
	}
	return (
		<>
			Now {plural(timesteps.length, "timestep")}, <Mono>{first}</Mono> to{" "}
			<Mono>{last}</Mono>.
		</>
	);
}

export function EditTimeAxisButton({ network }: { network: Network }) {
	const [open, setOpen] = useState(false);

	return (
		<>
			<Button variant="outline" size="sm" onClick={() => setOpen(true)}>
				<PencilSimpleIcon data-icon="inline-start" />
				Edit time axis
			</Button>
			<EditTimeAxisDialog
				network={network}
				open={open}
				onOpenChange={setOpen}
			/>
		</>
	);
}

function EditTimeAxisDialog({
	network,
	open,
	onOpenChange,
}: {
	network: Network;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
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
			<DialogContent className="sm:max-w-lg">
				{open && (
					<EditTimeAxis
						network={network}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function EditTimeAxis({
	network,
	onSubmittingChange,
	onDone,
}: {
	network: Network;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const { project, name } = network;
	const [baseVersion, setBaseVersion] = useState(network.version_id);
	const [stale, setStale] = useState(false);
	const [refused, setRefused] = useState<HeldSeries[] | undefined>(undefined);
	const index = useQuery(getGetNetworkSeriesIndexQueryOptions(project, name));
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const timesteps = network.timesteps ?? [];

	const held =
		index.data === undefined
			? undefined
			: heldSeries(index.data, typeMaps(types.data?.items ?? []).names);
	const inTheWay = refused ?? (held?.length ? held : undefined);
	const total = Math.max(inTheWay?.length ?? 0, held?.length ?? 0);

	const reload = async () => {
		const fresh = await queryClient.fetchQuery({
			...getGetNetworkQueryOptions(project, name),
			staleTime: 0,
		});
		await queryClient.invalidateQueries({
			queryKey: getGetNetworkSeriesIndexQueryKey(project, name),
		});
		setRefused(undefined);
		setStale(false);
		setBaseVersion(fresh.version_id);
	};

	const refuseForSeries = async (problem: Problem) => {
		setRefused(seriesInTheWay(problem));
		await queryClient.invalidateQueries({
			queryKey: getGetNetworkSeriesIndexQueryKey(project, name),
		});
	};

	return (
		<div className="grid gap-4">
			<DialogHeader>
				<DialogTitle>Edit time axis</DialogTitle>
				<DialogDescription>
					{inTheWay === undefined &&
						`Replaces the timestep labels of ${name} in one new version. `}
					<AxisNow timesteps={timesteps} />
				</DialogDescription>
			</DialogHeader>
			{stale && (
				<Alert variant="destructive">
					<AlertTitle>{name} changed since you opened it.</AlertTitle>
					<AlertDescription>
						Reload it to edit the axis it holds now.
					</AlertDescription>
					<AlertAction>
						<Button size="sm" variant="outline" onClick={() => void reload()}>
							Reload
						</Button>
					</AlertAction>
				</Alert>
			)}
			{index.isPending ? (
				<Skeleton className="h-40 w-full" />
			) : inTheWay !== undefined ? (
				<>
					<SeriesInTheWay series={inTheWay} total={total} />
					{timesteps.length > 0 && (
						<SliceForm
							key={baseVersion}
							network={network}
							version={baseVersion}
							seriesTotal={total}
							onStale={() => setStale(true)}
							onSubmittingChange={onSubmittingChange}
							onDone={onDone}
						/>
					)}
				</>
			) : (
				<ReplaceForm
					key={baseVersion}
					network={network}
					version={baseVersion}
					noSeries={held !== undefined}
					onStale={() => setStale(true)}
					onRefused={refuseForSeries}
					onSubmittingChange={onSubmittingChange}
					onDone={onDone}
				/>
			)}
		</div>
	);
}

function SeriesInTheWay({
	series,
	total,
}: {
	series: readonly HeldSeries[];
	total: number;
}) {
	const more = total - Math.min(series.length, LISTED);
	return (
		<>
			<Alert>
				<WarningIcon />
				<AlertTitle>
					{total === 1
						? "1 input series uses this axis, so it cannot be replaced"
						: `${formatCount(total)} input series use this axis, so it cannot be replaced`}
				</AlertTitle>
				<AlertDescription>
					Each series holds one value per timestep. New labels would leave them
					without a match. Remove the series first, or keep a range of the
					timesteps you have.
				</AlertDescription>
			</Alert>
			<div className="flex flex-col gap-1.5">
				<SectionLabel render={<p />}>Series in the way</SectionLabel>
				<ul
					aria-label="Series in the way"
					className="divide-y rounded-lg border text-sm"
				>
					{series.slice(0, LISTED).map(({ type, component, attribute }) => (
						<li
							key={`${type}.${component}.${attribute}`}
							className="grid grid-cols-[8rem_1fr] gap-3 px-3 py-1.5"
						>
							<span className="text-muted-foreground">{type}</span>
							<span>
								<Mono>{component}</Mono>
								{" · "}
								<Mono>{attribute}</Mono>
							</span>
						</li>
					))}
					{more > 0 && (
						<li className="px-3 py-1.5 text-muted-foreground">
							+{formatCount(more)} more
						</li>
					)}
				</ul>
			</div>
		</>
	);
}

interface FormProps {
	network: Network;
	version: Network["version_id"];
	onStale: () => void;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}

function ReplaceForm({
	network,
	version,
	noSeries,
	onStale,
	onRefused,
	onSubmittingChange,
	onDone,
}: FormProps & {
	noSeries: boolean;
	onRefused: (problem: Problem) => Promise<void>;
}) {
	const queryClient = useQueryClient();
	const { refusal, reset, refuse, clear } = useRefusal<"timesteps">();
	const write = useWriteNetworkTimesteps({
		request: { headers: ifMatch(version) },
	});
	const timesteps = network.timesteps ?? [];
	const span = spanOf(timesteps);

	const form = useAppForm({
		defaultValues: {
			timeAxis:
				span !== undefined
					? { ...defaultTimeAxis("define"), ...span }
					: defaultTimeAxis(timesteps.length > 0 ? "csv" : "define"),
		},
		onSubmit: async ({ value }) => {
			reset();
			const labels = timeAxisTimesteps(value.timeAxis) ?? [];
			onSubmittingChange(true);
			try {
				try {
					await write.mutateAsync({
						project: network.project,
						name: network.name,
						data: { timesteps: labels },
					});
				} catch (error) {
					const problem = readProblem(error);
					const slug = problem === undefined ? undefined : problemSlug(problem);
					if (problem !== undefined && slug === "timesteps-have-series") {
						await onRefused(problem);
					} else if (slug === "precondition-failed") {
						onStale();
					} else {
						refuse(error, ["timesteps"]);
					}
					return;
				}
				await settle(queryClient, network);
				toast.success(`Replaced the time axis of ${network.name}.`);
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
			{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
			<TimeAxisFields
				form={form}
				fields="timeAxis"
				idPrefix="edit-time-axis"
				offerNone={false}
				refusal={refusal.fields.timesteps}
				onEdit={() => clear("timesteps")}
			/>
			{noSeries && (
				<p className="flex items-center gap-1.5 text-muted-foreground text-sm">
					<CheckCircleIcon className="size-4 text-success" weight="fill" />
					No input series use the axis, so it can be replaced.
				</p>
			)}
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
						<Button type="submit" disabled={submitting}>
							{submitting ? "Replacing…" : "Replace time axis"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}

function rangeProblem(
	labels: readonly string[],
	from: string,
	to: string,
): string | undefined {
	return labels.indexOf(to) < labels.indexOf(from)
		? "The end is before the start."
		: undefined;
}

function SliceForm({
	network,
	version,
	seriesTotal,
	onStale,
	onSubmittingChange,
	onDone,
}: FormProps & { seriesTotal: number }) {
	const queryClient = useQueryClient();
	const { refusal, reset, show } = useRefusal<never>();
	const slice = useSliceNetworkTimesteps({
		request: { headers: ifMatch(version) },
	});
	const labels = network.timesteps ?? [];
	const items = labels.map((label) => ({ value: label, label }));

	const form = useAppForm({
		defaultValues: {
			from: labels[0] ?? "",
			to: labels[labels.length - 1] ?? "",
		},
		onSubmit: async ({ value }) => {
			reset();
			const keep = labels.slice(
				labels.indexOf(value.from),
				labels.indexOf(value.to) + 1,
			);
			onSubmittingChange(true);
			try {
				try {
					await slice.mutateAsync({
						project: network.project,
						name: network.name,
						data: { keep },
					});
				} catch (error) {
					const problem = readProblem(error);
					if (
						problem !== undefined &&
						problemSlug(problem) === "precondition-failed"
					) {
						onStale();
					} else {
						show({
							fields: {},
							form: problem?.detail ?? "Could not slice the time axis.",
						});
					}
					return;
				}
				await settle(queryClient, network);
				toast.success(
					`Sliced ${network.name} to ${plural(keep.length, "timestep")}.`,
				);
				onDone();
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const labelSelect = (
		field: "from" | "to",
		title: string,
		message: string | undefined,
		value: string,
		onChange: (next: string) => void,
	) => (
		<Field data-invalid={message !== undefined}>
			<FieldLabel htmlFor={`slice-${field}`}>{title}</FieldLabel>
			<Select
				value={value}
				onValueChange={(next) => onChange(next ?? value)}
				items={items}
			>
				<SelectTrigger
					id={`slice-${field}`}
					className="w-full font-mono"
					aria-invalid={message !== undefined}
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{labels.map((label) => (
						<SelectItem key={label} value={label} className="font-mono">
							{label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<FieldMessage error={message} />
		</Field>
	);

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid gap-3"
		>
			{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
			<FieldSet className="gap-2">
				<FieldLegend variant="label" className="mb-0">
					Slice to a range
				</FieldLegend>
				<div className="grid grid-cols-2 gap-4">
					<form.Field name="from">
						{(field) =>
							labelSelect(
								"from",
								"From",
								undefined,
								field.state.value,
								(next) => field.handleChange(next),
							)
						}
					</form.Field>
					<form.Field
						name="to"
						validators={{
							onChangeListenTo: ["from"],
							onChange: ({ value, fieldApi }) =>
								rangeProblem(
									labels,
									fieldApi.form.getFieldValue("from"),
									value,
								),
						}}
					>
						{(field) =>
							labelSelect(
								"to",
								"To (inclusive)",
								shownError(undefined, field.state.meta),
								field.state.value,
								(next) => field.handleChange(next),
							)
						}
					</form.Field>
				</div>
			</FieldSet>
			<form.Subscribe selector={(state) => state.values}>
				{({ from, to }) => {
					const kept = labels.indexOf(to) - labels.indexOf(from) + 1;
					return (
						<p className="text-muted-foreground text-sm">
							{kept <= 0
								? null
								: kept === labels.length
									? `Keeps all ${plural(labels.length, "timestep")}. Choose a shorter range.`
									: `Keeps ${formatCount(kept)} of ${formatCount(labels.length)} timesteps and cuts ${seriesTotal === 1 ? "the series" : `all ${formatCount(seriesTotal)} series`} to match, in one version. The network will need to be run again.`}
						</p>
					);
				}}
			</form.Subscribe>
			<form.Subscribe
				selector={(state) => [state.isSubmitting, state.values] as const}
			>
				{([submitting, { from, to }]) => (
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
								(from === labels[0] && to === labels[labels.length - 1])
							}
						>
							{submitting ? "Slicing…" : "Slice to range"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
