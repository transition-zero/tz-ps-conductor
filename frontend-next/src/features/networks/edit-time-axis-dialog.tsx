import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-composer/sdk/client";
import type {
	Error as ApiProblem,
	Network,
	NetworkSeriesIndex,
} from "@tz-ps-composer/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkSeriesIndexQueryKey,
	getGetNetworkSeriesIndexQueryOptions,
	getGetNetworkSeriesQueryKey,
	getGetNetworkSnapshotWeightingsQueryKey,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	useSliceNetworkTimesteps,
	useWriteNetworkTimesteps,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import { useState } from "react";
import { ReadFailed } from "@/features/networks/read-failed";
import { TimeAxisFields } from "@/features/networks/time-axis/time-axis-fields";
import {
	isSameAxis,
	spanOf,
	stepChoiceOf,
	timestepKey,
	timestepLabel,
} from "@/features/networks/time-axis/timesteps";
import {
	defaultTimeAxis,
	type TimeAxisValue,
	timeAxisProblem,
	timeAxisTimesteps,
} from "@/features/networks/time-axis/utils";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@/ui/combobox";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { TriangleAlert } from "@/ui/icons";
import { Label } from "@/ui/label";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

const LISTED = 3;
// A year of hourly labels is 8,760 options; the picker renders the first matches only.
const PICKER_LIMIT = 50;

interface HeldSeries {
	type: string;
	component: string;
	attribute: string;
}

type Stale = { stale: true; detail?: string };
type Refusal = Stale | { stale: false; detail: string };

function isStale(error: unknown) {
	const type = problemOf(error)?.type;
	return (
		(error instanceof ApiError && error.status === 412) ||
		type === "/problems/precondition-failed" ||
		type === "/problems/version-conflict"
	);
}

function heldSeries(
	index: NetworkSeriesIndex,
	names: ReadonlyMap<string, string>,
): HeldSeries[] {
	return Object.entries(index.series).flatMap(([token, attributes]) =>
		Object.entries(attributes).flatMap(([attribute, components]) =>
			Object.keys(components).map((component) => ({
				type: names.get(token) ?? token,
				component,
				attribute,
			})),
		),
	);
}

// Located as `Type.component.attribute`; a component name may itself hold dots.
function seriesInTheWay(problem: Partial<ApiProblem> | null): HeldSeries[] {
	return (problem?.errors ?? []).map(({ location }) => {
		const parts = location.split(".");
		return {
			type: parts[0] ?? location,
			component: parts.slice(1, -1).join("."),
			attribute: parts.length > 1 ? (parts[parts.length - 1] ?? "") : "",
		};
	});
}

// Resolves once the network itself is read again, so a dialog reopened at once
// opens on the new axis and version.
function refreshAxis(queryClient: QueryClient, project: string, name: string) {
	for (const queryKey of [
		getListNetworkVersionsQueryKey(project, name),
		getGetNetworkSnapshotWeightingsQueryKey(project, name),
		getGetNetworkSeriesIndexQueryKey(project, name),
		getListAllNetworksQueryKey(),
		getListNetworksQueryKey(project),
	])
		void queryClient.invalidateQueries({ queryKey });
	void invalidatePath(
		queryClient,
		getGetNetworkSeriesQueryKey(project, name)[0],
	);
	void invalidatePath(
		queryClient,
		`${getGetNetworkQueryKey(project, name)[0]}/components`,
	);
	return queryClient.invalidateQueries({
		queryKey: getGetNetworkQueryKey(project, name),
	});
}

function currentAxis(timesteps: readonly string[]): TimeAxisValue {
	if (timesteps.length === 0) return defaultTimeAxis("define");
	const span = spanOf(timesteps);
	return span === undefined
		? defaultTimeAxis("csv")
		: {
				...defaultTimeAxis("define"),
				...span,
				preset: stepChoiceOf(span.every, span.unit),
			};
}

export function EditTimeAxisDialog({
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
				if (next || !submitting) onOpenChange(next);
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!submitting}>
				<EditTimeAxis
					network={network}
					onSubmittingChange={setSubmitting}
					onDone={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

interface FormProps {
	network: Network;
	version: string | undefined;
	timesteps: readonly string[];
	onRefused: (refusal: Refusal | undefined) => void;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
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
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const { project, name } = network;
	// The forms work on the axis and series the If-Match version holds, taken when the
	// dialog opens and replaced only by Reload: a background refetch must not swap the
	// form under a draft.
	const [opened, setOpened] = useState(() => ({
		version: network.version_id ?? undefined,
		timesteps: network.timesteps ?? [],
	}));
	const { version, timesteps } = opened;
	const [series, setSeries] = useState<NetworkSeriesIndex>();
	const [refusal, setRefusal] = useState<Refusal>();
	const [refused, setRefused] = useState<HeldSeries[]>();
	const [gone, setGone] = useState(false);
	const [reloading, setReloading] = useState(false);
	if (gone) throw notFound();
	const seriesOptions = (at: string | undefined) =>
		getGetNetworkSeriesIndexQueryOptions(
			project,
			name,
			at === undefined ? undefined : { version: at },
		);
	const index = useQuery(seriesOptions(version));
	if (series === undefined && index.data !== undefined) setSeries(index.data);
	if (
		isApiNotFound(index.error) &&
		problemOf(index.error)?.type !== "/problems/version-not-found"
	)
		throw notFound();
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const names = new Map(
		(types.data?.items ?? []).map((type) => [
			type.url_token,
			type.component_type,
		]),
	);
	const held = series === undefined ? undefined : heldSeries(series, names);
	const inTheWay = refused ?? (held?.length ? held : undefined);
	const total = Math.max(inTheWay?.length ?? 0, held?.length ?? 0);
	const readSeries = (at: string | undefined) =>
		queryClient.fetchQuery({ ...seriesOptions(at), staleTime: 0 });

	const reload = async () => {
		let fresh: Network;
		let freshSeries: NetworkSeriesIndex;
		try {
			fresh = await queryClient.fetchQuery({
				...getGetNetworkQueryOptions(project, name),
				staleTime: 0,
			});
			freshSeries = await readSeries(fresh.version_id ?? undefined);
		} catch (error) {
			if (problemOf(error)?.type === "/problems/version-not-found")
				setRefusal({ stale: true });
			else if (isApiNotFound(error)) setGone(true);
			else
				setRefusal({
					stale: true,
					detail:
						problemOf(error)?.detail ??
						t`Could not read the network. Try again.`,
				});
			return;
		}
		setRefused(undefined);
		setRefusal(undefined);
		setSeries(freshSeries);
		setOpened({
			version: fresh.version_id ?? undefined,
			timesteps: fresh.timesteps ?? [],
		});
	};

	// The file-backed warehouse keeps only the latest version, so a version retired since
	// the dialog opened answers its series read with 404 version-not-found.
	const retired =
		series === undefined &&
		problemOf(index.error)?.type === "/problems/version-not-found";
	const shownRefusal: Refusal | undefined =
		refusal ?? (retired ? { stale: true } : undefined);

	const formProps: FormProps = {
		network,
		version,
		timesteps,
		onRefused: setRefusal,
		onSubmittingChange,
		onDone,
	};

	return (
		<div className="grid min-w-0 gap-4">
			<DialogHeader>
				<DialogTitle>{t`Edit time axis`}</DialogTitle>
			</DialogHeader>
			{shownRefusal !== undefined && (
				<p
					role="alert"
					className="flex flex-wrap items-center gap-x-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{shownRefusal.stale
						? [t`${name} changed since you opened it.`, shownRefusal.detail]
								.filter(Boolean)
								.join(" ")
						: shownRefusal.detail}
					{shownRefusal.stale && (
						<Button
							variant="link"
							size="xs"
							className="px-0"
							disabled={reloading}
							onClick={() => {
								setReloading(true);
								void reload().finally(() => setReloading(false));
							}}
						>
							{t`Reload`}
						</Button>
					)}
				</p>
			)}
			{retired ? null : series === undefined && index.isError ? (
				<ReadFailed error={index.error} onRetry={() => void index.refetch()} />
			) : series === undefined ? (
				<Skeleton className="h-40 w-full" />
			) : inTheWay !== undefined ? (
				<>
					<SeriesInTheWay series={inTheWay} total={total} />
					{timesteps.length > 0 && (
						<SliceForm key={version} {...formProps} seriesTotal={total} />
					)}
				</>
			) : (
				<ReplaceForm
					key={version}
					{...formProps}
					onSeriesHeld={(problem) => {
						setRefused(seriesInTheWay(problem));
						readSeries(version).then(setSeries, () => undefined);
					}}
				/>
			)}
		</div>
	);
}

function SectionLabel({ children }: { children: string }) {
	return (
		<span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
			{children}
		</span>
	);
}

function SeriesInTheWay({
	series,
	total,
}: {
	series: readonly HeldSeries[];
	total: number;
}) {
	const { t, i18n } = useLingui();
	const more = total - Math.min(series.length, LISTED);
	const listName = t`Series in the way`;
	return (
		<>
			<div className="flex gap-2.5 rounded-xl border px-4 py-3">
				<TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
				<div className="grid gap-1">
					<p className="font-semibold">
						{t`${plural(total, {
							one: "# input series uses this axis, so it cannot be replaced",
							other: "# input series use this axis, so it cannot be replaced",
						})}`}
					</p>
					<p className="text-foreground-secondary">
						{t`Each series holds one value per snapshot. New labels would leave them without a match. Remove the series first, or keep a range of the snapshots you have.`}
					</p>
				</div>
			</div>
			<div className="grid gap-1.5">
				<SectionLabel>{listName}</SectionLabel>
				<ul aria-label={listName} className="divide-y rounded-lg border">
					{series.slice(0, LISTED).map(({ type, component, attribute }) => (
						<li
							key={`${type}.${component}.${attribute}`}
							className="flex gap-3 px-3 py-1.5"
						>
							<span className="w-36 shrink-0 truncate">{type}</span>
							<span className="min-w-0 font-mono wrap-anywhere">
								{component} · {attribute}
							</span>
						</li>
					))}
					{more > 0 && (
						<li className="px-3 py-1.5">{t`+${i18n.number(more)} more`}</li>
					)}
				</ul>
			</div>
		</>
	);
}

function Footer({
	submitting,
	disabled,
	label,
	onCancel,
}: {
	submitting: boolean;
	disabled: boolean;
	label: string;
	onCancel: () => void;
}) {
	const { t } = useLingui();
	return (
		<DialogFooter>
			<Button
				type="button"
				variant="ghost"
				size="lg"
				disabled={submitting}
				onClick={onCancel}
			>
				{t`Cancel`}
			</Button>
			<Button type="submit" size="lg" disabled={disabled || submitting}>
				{label}
			</Button>
		</DialogFooter>
	);
}

function ifMatch(version: string | undefined): Record<string, string> {
	return version === undefined ? {} : { "If-Match": `"${version}"` };
}

function ReplaceForm({
	network,
	version,
	timesteps,
	onRefused,
	onSeriesHeld,
	onSubmittingChange,
	onDone,
}: FormProps & {
	onSeriesHeld: (problem: Partial<ApiProblem> | null) => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const write = useWriteNetworkTimesteps({
		request: { headers: ifMatch(version) },
	});
	const { project, name } = network;

	const form = useForm({
		defaultValues: { axis: currentAxis(timesteps) },
		onSubmit: async ({ value }) => {
			onRefused(undefined);
			onSubmittingChange(true);
			try {
				await write.mutateAsync({
					project,
					name,
					data: {
						timesteps: timeAxisTimesteps(value.axis) ?? [],
						title: t`Edit time axis`,
					},
				});
				await refreshAxis(queryClient, project, name);
				toast.add({ title: t`Time axis saved`, type: "success" });
				onDone();
			} catch (error) {
				const problem = problemOf(error);
				if (problem?.type === "/problems/timesteps-have-series")
					onSeriesHeld(problem);
				else if (isStale(error)) onRefused({ stale: true });
				else
					onRefused({
						stale: false,
						detail:
							problem?.detail ?? t`Could not save the time axis. Try again.`,
					});
			} finally {
				onSubmittingChange(false);
			}
		},
	});
	const axis = useStore(form.store, (state) => state.values.axis);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
	const unchanged = isSameAxis(timeAxisTimesteps(axis) ?? [], timesteps);

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid min-w-0 gap-4"
		>
			<form.Field name="axis">
				{(field) => (
					<TimeAxisFields
						value={field.state.value}
						onChange={field.handleChange}
					/>
				)}
			</form.Field>
			<p className="text-foreground-secondary">
				{t`Saves a new version. The network will need to be run again.`}
			</p>
			<Footer
				submitting={submitting}
				disabled={timeAxisProblem(axis) !== undefined || unchanged}
				label={t`Save time axis`}
				onCancel={onDone}
			/>
		</form>
	);
}

// A typed label matches a stored one exactly first, then any spelling of the
// same time that names one snapshot only.
function axisLookup(labels: readonly string[]) {
	const exact = new Map(labels.map((label, index) => [label, index]));
	const byTime = new Map<string, number[]>();
	labels.forEach((label, index) => {
		const key = timestepKey(label);
		byTime.set(key, [...(byTime.get(key) ?? []), index]);
	});
	const at = (typed: string) => {
		const trimmed = typed.trim();
		const found = exact.get(typed) ?? exact.get(trimmed);
		if (found !== undefined) return found;
		const matches = byTime.get(timestepKey(trimmed)) ?? [];
		return matches.length === 1 ? matches[0] : undefined;
	};
	const shown = (index: number) => {
		const label = labels[index] ?? "";
		const short = timestepLabel(label);
		return at(short) === index ? short : label;
	};
	const indices = labels.map((_, index) => index);
	return { labels, indices, at, shown };
}

function SliceForm({
	network,
	version,
	timesteps,
	seriesTotal,
	onRefused,
	onSubmittingChange,
	onDone,
}: FormProps & { seriesTotal: number }) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const slice = useSliceNetworkTimesteps({
		request: { headers: ifMatch(version) },
	});
	const { project, name } = network;
	const [{ labels, indices, at, shown }] = useState(() =>
		axisLookup(timesteps),
	);
	const offAxis = t`Not a snapshot on this axis.`;

	const form = useForm({
		defaultValues: {
			from: shown(0),
			to: shown(labels.length - 1),
		},
		onSubmit: async ({ value }) => {
			const keep = labels.slice(at(value.from), (at(value.to) ?? -1) + 1);
			onRefused(undefined);
			onSubmittingChange(true);
			try {
				const { warnings } = await slice.mutateAsync({
					project,
					name,
					data: { keep },
				});
				await refreshAxis(queryClient, project, name);
				toast.add({
					title: t`Time axis sliced`,
					type: "success",
					description: warnings.length
						? warnings.map((warning) => (
								<span
									key={`${warning.type}:${warning.location}`}
									className="block"
								>
									{warning.message}
								</span>
							))
						: undefined,
				});
				onDone();
			} catch (error) {
				onRefused(
					isStale(error)
						? { stale: true }
						: {
								stale: false,
								detail:
									problemOf(error)?.detail ??
									t`Could not slice the time axis. Try again.`,
							},
				);
			} finally {
				onSubmittingChange(false);
			}
		},
	});
	const values = useStore(form.store, (state) => state.values);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
	const from = at(values.from);
	const to = at(values.to);
	const fromError = from === undefined ? offAxis : undefined;
	const toError =
		to === undefined
			? offAxis
			: from !== undefined && to < from
				? t`The end is before the start.`
				: undefined;
	const kept =
		from !== undefined && to !== undefined && to >= from
			? to - from + 1
			: undefined;
	// The slice API refuses a kept label that is empty or has spaces at either end.
	const unkeepable =
		kept === undefined
			? undefined
			: labels
					.slice(from, (to ?? 0) + 1)
					.find((label) => label === "" || label.trim() !== label);

	const picker = (
		field: "from" | "to",
		label: string,
		error: string | undefined,
	) => (
		<form.Field name={field}>
			{(state) => (
				<div className="grid gap-1.5">
					<Label htmlFor={`slice-${field}`}>{label}</Label>
					<Combobox<number>
						items={indices}
						limit={PICKER_LIMIT}
						value={at(state.state.value) ?? null}
						inputValue={state.state.value}
						onInputValueChange={(text, { reason }) => {
							// Base UI clears the input to the empty selection's label as the picker
							// closes; a person's own clear arrives as input-change.
							if (reason !== "input-clear") state.handleChange(text);
						}}
						onValueChange={(index) => {
							if (index !== null) state.handleChange(shown(index));
						}}
						itemToStringLabel={shown}
						filter={(index, query) => {
							const typed = query.trim().toLowerCase();
							return (
								shown(index).toLowerCase().includes(typed) ||
								(labels[index] ?? "").toLowerCase().includes(typed)
							);
						}}
					>
						<ComboboxInput
							id={`slice-${field}`}
							aria-invalid={error !== undefined}
							aria-describedby={error ? `slice-${field}-error` : undefined}
						/>
						<ComboboxContent>
							<ComboboxEmpty>{t`No snapshot matches.`}</ComboboxEmpty>
							<ComboboxList>
								{(index: number) => (
									<ComboboxItem key={index} value={index}>
										{shown(index)}
									</ComboboxItem>
								)}
							</ComboboxList>
						</ComboboxContent>
					</Combobox>
					{error !== undefined && (
						<span
							id={`slice-${field}-error`}
							className="text-xs text-destructive"
						>
							{error}
						</span>
					)}
				</div>
			)}
		</form.Field>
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
			<fieldset className="grid gap-1.5">
				<legend className="mb-1.5">
					<SectionLabel>{t`Slice to a range`}</SectionLabel>
				</legend>
				<div className="grid grid-cols-2 gap-4">
					{picker("from", t`From`, fromError)}
					{picker("to", t`To (inclusive)`, toError)}
				</div>
			</fieldset>
			{kept !== undefined && (
				<p className="text-foreground-secondary">
					{kept === labels.length
						? t`${plural(labels.length, {
								one: "Keeps the only snapshot.",
								other: "Keeps all # snapshots. Choose a shorter range.",
							})}`
						: seriesTotal === 1
							? t`Keeps ${i18n.number(kept)} of ${plural(labels.length, { one: "# snapshot", other: "# snapshots" })} and cuts the series to match, in one version. The network will need to be run again.`
							: t`Keeps ${i18n.number(kept)} of ${plural(labels.length, { one: "# snapshot", other: "# snapshots" })} and cuts ${plural(seriesTotal, { one: "the # series", other: "all # series" })} to match, in one version. The network will need to be run again.`}
				</p>
			)}
			{unkeepable !== undefined && (
				<p className="text-destructive">
					{unkeepable === ""
						? t`An empty label sits in this range, so a slice cannot keep it. Choose a range without it.`
						: t`“${unkeepable}” has spaces at either end, so a slice cannot keep it. Choose a range without it.`}
				</p>
			)}
			<Footer
				submitting={submitting}
				disabled={
					kept === undefined ||
					kept === labels.length ||
					unkeepable !== undefined
				}
				label={t`Slice to range`}
				onCancel={onDone}
			/>
		</form>
	);
}
