import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type {
	Error as ApiProblem,
	Network,
	NetworkSeriesIndex,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkSeriesIndexQueryKey,
	getGetNetworkSeriesIndexQueryOptions,
	getGetNetworkSeriesQueryKey,
	getGetNetworkSnapshotWeightingsQueryKey,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	useSliceNetworkTimesteps,
	useWriteNetworkTimesteps,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChartOverviewStrip } from "@/components/chart/overview-strip";
import { ChartStoreContext, createChartStore } from "@/components/chart/store";
import {
	instantOf,
	parseLabels,
	spanWindow,
	windowBounds,
} from "@/components/chart/time";
import { announceSaved, holdNetwork } from "@/features/drafts/draft-lock";
import { ReadFailed } from "@/features/networks/read-failed";
import { RefusalNotice } from "@/features/networks/refusal-notice";
import {
	endFor,
	lengthFor,
	monthIndex,
	type SliceUnit,
	sliceUnits,
} from "@/features/networks/slice-range";
import { Choice } from "@/features/networks/time-axis/choice";
import { TimeAxisFields } from "@/features/networks/time-axis/time-axis-fields";
import {
	type Connector,
	isSameAxis,
	spanOf,
	stepChoiceOf,
	timestepKey,
	timestepLabel,
	unitWord,
} from "@/features/networks/time-axis/timesteps";
import {
	defaultTimeAxis,
	type TimeAxisValue,
	timeAxisProblem,
	timeAxisTimesteps,
} from "@/features/networks/time-axis/utils";
import { useStaleReload } from "@/features/networks/use-stale-reload";
import {
	type DialogRefusal,
	ifMatch,
	isGone,
	isRetired,
	refusalOf,
} from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { problemOf } from "@/lib/errors";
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
import { Input } from "@/ui/input";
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

// An error of a refusal for constraints is located by the constraint's place in the
// network's list, `body.constraints.<n>.expression`, and holds no name. Where the list at
// hand names every one, each message follows its constraint's name; otherwise the
// messages follow the server's summary, which names the constraints together.
function axisRefusalOf(
	error: unknown,
	fallback: string,
	constraints: Network["constraints"],
): DialogRefusal {
	const refusal = refusalOf(error, fallback);
	const problem = problemOf(error);
	if (refusal.stale || problem?.type !== "/problems/invalid-constraints")
		return refusal;
	const errors = problem.errors ?? [];
	if (errors.length === 0) return refusal;
	const named = errors.map(({ location, message }) => {
		const place = /^body\.constraints\.(\d+)\./.exec(location)?.[1];
		const name =
			place === undefined ? undefined : constraints?.[Number(place)]?.name;
		return name === undefined ? undefined : `${name}: ${message}`;
	});
	const detail = named.every((line) => line !== undefined)
		? named.join(" ")
		: `${refusal.detail}: ${errors.map(({ message }) => message).join(" ")}`;
	return { stale: false, detail };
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
			<DialogContent className="sm:max-w-140" showCloseButton={!submitting}>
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
	onRefused: (refusal: DialogRefusal | undefined) => void;
	reloading: boolean;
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
	const [refused, setRefused] = useState<HeldSeries[]>();
	const seriesOptions = (at: string | undefined) =>
		getGetNetworkSeriesIndexQueryOptions(
			project,
			name,
			at === undefined ? undefined : { version: at },
		);
	const index = useQuery(seriesOptions(version));
	if (series === undefined && index.data !== undefined) setSeries(index.data);
	if (isGone(index.error)) throw notFound();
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
	const { refusal, refuse, reload, reloading } = useStaleReload(
		network,
		readSeries,
	);
	// A write and a Reload never overlap: a write's late 412 would mark stale the
	// version Reload installed.
	const [writing, setWriting] = useState(false);

	const reloadAxis = async () => {
		const fresh = await reload();
		if (fresh === undefined) return;
		setRefused(undefined);
		setSeries(fresh.read);
		setOpened({
			version: fresh.network.version_id ?? undefined,
			timesteps: fresh.network.timesteps ?? [],
		});
	};

	const retired = series === undefined && isRetired(index.error);
	const shownRefusal: DialogRefusal | undefined =
		refusal ?? (retired ? { stale: true } : undefined);

	const formProps: FormProps = {
		network,
		version,
		timesteps,
		onRefused: refuse,
		reloading,
		onSubmittingChange: (next) => {
			setWriting(next);
			onSubmittingChange(next);
		},
		onDone,
	};

	return (
		<div className="grid min-w-0 gap-4">
			<DialogHeader>
				<DialogTitle>{t`Edit time axis`}</DialogTitle>
			</DialogHeader>
			{shownRefusal !== undefined && (
				<RefusalNotice
					name={name}
					refusal={shownRefusal}
					onReload={() => void reloadAxis()}
					busy={reloading || writing}
				/>
			)}
			{retired ? null : series === undefined && index.isError ? (
				<ReadFailed error={index.error} onRetry={() => void index.refetch()} />
			) : series === undefined ? (
				<Skeleton className="h-40 w-full" />
			) : inTheWay !== undefined ? (
				<>
					<SeriesInTheWay series={inTheWay} total={total} />
					{timesteps.length > 0 && <SliceForm key={version} {...formProps} />}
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
	return (
		<div className="grid gap-2 rounded-xl border px-4 py-3">
			<p className="flex items-center gap-2.5 font-semibold">
				<TriangleAlert className="size-4 shrink-0 text-warning" />
				{t`Input series are present, so time axis can only be sliced.`}
			</p>
			<div className="grid gap-0.5 ps-6.5">
				<ul
					aria-label={t`Series in the way`}
					className="m-0 grid min-w-0 list-disc gap-0.5 ps-4 text-xs"
				>
					{series.slice(0, LISTED).map(({ type, component, attribute }) => (
						<li key={`${type}.${component}.${attribute}`}>
							<span className="text-foreground-secondary">{type}</span>{" "}
							<span className="font-mono wrap-anywhere">
								{component} · {attribute}
							</span>
						</li>
					))}
				</ul>
				{more > 0 && (
					<span className="ps-4 text-xs text-foreground-secondary">
						{t`+${i18n.number(more)} more`}
					</span>
				)}
			</div>
		</div>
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

function ReplaceForm({
	network,
	version,
	timesteps,
	onRefused,
	reloading,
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
				const timesteps = timeAxisTimesteps(value.axis) ?? [];
				const landed = await holdNetwork(project, name, async () => {
					await write.mutateAsync({
						project,
						name,
						data: { timesteps, title: t`Edit time axis` },
					});
					track("network_edited", {
						what: "time_axis",
						timesteps: timesteps.length,
					});
					announceSaved(project, name);
					return true;
				});
				if (!landed.ran) {
					onRefused({ stale: false, detail: landed.why });
					return;
				}
				await refreshAxis(queryClient, project, name);
				toast.add({ title: t`Time axis saved`, type: "success" });
				onDone();
			} catch (error) {
				const problem = problemOf(error);
				if (problem?.type === "/problems/timesteps-have-series")
					onSeriesHeld(problem);
				else
					onRefused(
						axisRefusalOf(
							error,
							t`Could not save the time axis. Try again.`,
							network.constraints,
						),
					);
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
			<Footer
				submitting={submitting}
				disabled={timeAxisProblem(axis) !== undefined || unchanged || reloading}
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

interface SliceValues {
	from: string;
	connector: Connector;
	to: string;
	length: string;
	unit: SliceUnit;
}

function SliceForm({
	network,
	version,
	timesteps,
	onRefused,
	reloading,
	onSubmittingChange,
	onDone,
}: FormProps) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const slice = useSliceNetworkTimesteps({
		request: { headers: ifMatch(version) },
	});
	const { project, name } = network;
	const [{ labels, indices, at, shown, times, axis, units, flat }] = useState(
		() => {
			const lookup = axisLookup(timesteps);
			const parsed = parseLabels(lookup.labels);
			return {
				...lookup,
				times: parsed,
				axis: parsed && {
					times: parsed,
					instants: lookup.labels.map((label, index) =>
						instantOf(label, parsed[index] ?? 0),
					),
				},
				units: sliceUnits(parsed),
				flat: lookup.labels.map(() => 0),
			};
		},
	);
	const count = labels.length;
	const offAxis = t`Not a snapshot on this axis.`;
	const wholeLength = (length: string) =>
		/^\d+$/.test(length) && Number(length) >= 1 ? Number(length) : undefined;
	const rangeOf = (value: SliceValues) => {
		const from = at(value.from);
		if (value.connector === "until") return { from, to: at(value.to) };
		const length = wholeLength(value.length);
		return {
			from,
			to:
				from === undefined || length === undefined || axis === undefined
					? undefined
					: endFor(axis, from, length, value.unit),
		};
	};

	const form = useForm({
		defaultValues: {
			from: shown(0),
			connector: "until",
			to: shown(count - 1),
			length: "1",
			unit: units[0] ?? "hours",
		} as SliceValues,
		onSubmit: async ({ value }) => {
			const { from, to } = rangeOf(value);
			const keep = labels.slice(from, (to ?? -1) + 1);
			onRefused(undefined);
			onSubmittingChange(true);
			try {
				const sliced = await holdNetwork(project, name, async () => {
					const answer = await slice.mutateAsync({
						project,
						name,
						data: { keep },
					});
					track("network_edited", {
						what: "time_axis_slice",
						timesteps: keep.length,
					});
					announceSaved(project, name);
					return answer;
				});
				if (!sliced.ran) {
					onRefused({ stale: false, detail: sliced.why });
					return;
				}
				const { warnings } = sliced.value;
				await refreshAxis(queryClient, project, name);
				toast.add({
					title: t`Time axis sliced`,
					type: "success",
					description: warnings.length
						? warnings.map((warning) => (
								<span
									key={`${warning.type}:${warning.location}:${warning.message}`}
									className="block"
								>
									{warning.type === "constraint-warning"
										? `${warning.location}: ${warning.message}`
										: warning.message}
								</span>
							))
						: undefined,
				});
				onDone();
			} catch (error) {
				onRefused(
					axisRefusalOf(
						error,
						t`Could not slice the time axis. Try again.`,
						network.constraints,
					),
				);
			} finally {
				onSubmittingChange(false);
			}
		},
	});
	const values = useStore(form.store, (state) => state.values);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
	const { from, to } = rangeOf(values);
	const fromError = from === undefined ? offAxis : undefined;
	const toError =
		values.connector !== "until"
			? undefined
			: to === undefined
				? offAxis
				: from !== undefined && to < from
					? t`The end is before the start.`
					: undefined;
	const lengthError =
		values.connector === "for" && wholeLength(values.length) === undefined
			? t`Enter a whole number of at least 1.`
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

	const [store] = useState(() =>
		createChartStore(spanWindow(from ?? 0, (to ?? count - 1) + 1, count)),
	);
	const range = useRef({ from, to });
	useEffect(() => {
		range.current = { from, to };
		if (from !== undefined && to !== undefined && to >= from)
			store.getState().zoom(spanWindow(from, to + 1, count));
	}, [store, from, to, count]);
	useEffect(
		() =>
			store.subscribe((state, previous) => {
				if (state.window === previous.window) return;
				const [start, end] = windowBounds(state.window, count);
				if (start === range.current.from && end - 1 === range.current.to)
					return;
				form.setFieldValue("from", shown(start));
				form.setFieldValue("to", shown(end - 1));
				form.setFieldValue("connector", "until");
			}),
		[store, form, shown, count],
	);

	const changeConnector = (next: Connector) => {
		if (next === "for" && axis !== undefined && kept !== undefined) {
			const fit = lengthFor(axis, from ?? 0, to ?? 0, units);
			form.setFieldValue("length", String(fit.length));
			form.setFieldValue("unit", fit.unit);
		}
		if (next === "until" && kept !== undefined)
			form.setFieldValue("to", shown(to ?? 0));
		form.setFieldValue("connector", next);
	};

	const picker = (
		field: "from" | "to",
		label: string,
		error: string | undefined,
	) => (
		<form.Field name={field}>
			{(state) => (
				<div className="grid min-w-0 flex-1 gap-1.5">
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

	const length = Number(values.length) || 0;
	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid min-w-0 gap-3"
		>
			<fieldset className="grid min-w-0 gap-3">
				<legend className="mb-1.5">
					<SectionLabel>{t`Slice to a range`}</SectionLabel>
				</legend>
				<ChartStoreContext value={store}>
					<SliceStrip labels={labels} times={times} flat={flat} />
				</ChartStoreContext>
				<div className="flex items-start gap-3">
					<div className="grid min-w-0 flex-1 gap-1.5">
						{picker("from", t`From`, fromError)}
						{kept !== undefined && (
							<span className="text-xs text-foreground-secondary">
								{t`${i18n.number(kept)} of ${plural(count, { one: "# snapshot", other: "# snapshots" })}`}
							</span>
						)}
					</div>
					<div className="grid gap-1.5">
						<Label htmlFor="slice-end">{t`End`}</Label>
						<Choice<Connector>
							id="slice-end"
							className="w-16.5 gap-1 px-2"
							value={values.connector}
							items={[
								{ value: "until", label: t`until` },
								...(units.length > 0
									? [{ value: "for" as const, label: t`for` }]
									: []),
							]}
							onChange={changeConnector}
						/>
					</div>
					{values.connector === "until" ? (
						picker("to", t`Until`, toError)
					) : (
						<div className="grid min-w-0 flex-1 gap-1.5">
							<Label htmlFor="slice-length">{t`Length`}</Label>
							<div className="flex gap-2">
								<form.Field name="length">
									{(state) => (
										<Input
											id="slice-length"
											inputMode="numeric"
											className="w-16 text-center"
											value={state.state.value}
											aria-invalid={lengthError !== undefined}
											aria-describedby={
												lengthError ? "slice-length-error" : undefined
											}
											onChange={(event) =>
												state.handleChange(event.target.value.trim())
											}
										/>
									)}
								</form.Field>
								<Choice<SliceUnit>
									aria-label={t`Length unit`}
									className="min-w-0 flex-1"
									value={values.unit}
									items={units.map((unit) => ({
										value: unit,
										label: unitWord(unit, length),
									}))}
									onChange={(unit) => form.setFieldValue("unit", unit)}
								/>
							</div>
							{lengthError !== undefined ? (
								<span
									id="slice-length-error"
									className="text-xs text-destructive"
								>
									{lengthError}
								</span>
							) : (
								kept !== undefined && (
									<span className="text-end text-xs text-foreground-secondary">
										{t`Ends ${shown(to ?? 0)}`}
									</span>
								)
							)}
						</div>
					)}
				</div>
			</fieldset>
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
					kept === count ||
					unkeepable !== undefined ||
					reloading
				}
				label={t`Slice to range`}
				onCancel={onDone}
			/>
		</form>
	);
}

function SliceStrip({
	labels,
	times,
	flat,
}: {
	labels: readonly string[];
	times: readonly number[] | undefined;
	flat: readonly number[];
}) {
	const { t, i18n } = useLingui();
	const months = useMemo(() => {
		const indices = (times ?? []).map(monthIndex);
		const starts = indices.flatMap((month, index) =>
			index === 0 || indices[index - 1] !== month ? [index] : [],
		);
		// At most twelve labels, so a multi-year axis does not crowd them.
		const every = Math.ceil(starts.length / 12);
		const spaced =
			starts.length > 1 ? starts.filter((_, at) => at % every === 0) : [];
		// A month the axis barely touches gives way to the next label, and one too near
		// the end would hang past the strip.
		const kept: number[] = [];
		for (const index of spaced) {
			const at = index / labels.length;
			if (at > 0.95) continue;
			const previous = kept.at(-1);
			if (previous !== undefined && at - previous / labels.length < 0.05)
				kept.pop();
			kept.push(index);
		}
		return kept;
	}, [times, labels.length]);
	return (
		<div className="grid gap-1">
			<div className="rounded-sm border bg-muted">
				<ChartOverviewStrip labels={labels} silhouette={flat} minLength={1} />
			</div>
			{months.length > 0 && (
				<ul
					aria-label={t`Months`}
					className="relative m-0 h-4 list-none p-0 text-xs text-foreground-secondary"
				>
					{months.map((index) => (
						<li
							key={index}
							className="absolute"
							style={{ insetInlineStart: `${(index / labels.length) * 100}%` }}
						>
							{i18n.date(new Date(times?.[index] ?? 0), {
								month: "short",
								timeZone: "UTC",
							})}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
