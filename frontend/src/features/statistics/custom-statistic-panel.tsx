import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { notFound, useBlocker, useRouterState } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type {
	DerivedValue,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	calculateNetworkDerivedValues,
	getCalculateNetworkDerivedValuesMutationKey,
	getGetNetworkQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useEffectEvent,
	useId,
	useRef,
	useState,
} from "react";
import { DiscardDialog } from "@/features/component-panel/discard-dialog";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import { ExpressionEditor } from "@/features/expressions/expression-editor";
import { FloatingField } from "@/features/forms/floating-field";
import { nameInUse } from "@/features/forms/names";
import { ReadFailed } from "@/features/networks/read-failed";
import { RefusalNotice } from "@/features/networks/refusal-notice";
import { useNetworkVersions } from "@/features/networks/use-network-versions";
import {
	type DialogRefusal,
	isGone,
	networkOverviewQueryOptions,
} from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { CustomStatisticPanelGone } from "@/features/statistics/custom-statistic-panel-gone";
import { CustomStatisticValue } from "@/features/statistics/custom-statistic-value";
import { derivedValuesQueryOptions } from "@/features/statistics/derived-values";
import { useCustomStatisticPanel } from "@/features/statistics/use-custom-statistic-panel";
import { askWhenSettled } from "@/features/statistics/use-return-focus";
import { useSaveCustomStatistics } from "@/features/statistics/use-save-custom-statistics";
import { useStatisticCheck } from "@/features/statistics/use-statistic-check";
import { addCustomStatisticButton } from "@/features/statistics/utils";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
} from "@/ui/drawer";
import { FieldError } from "@/ui/field";
import { XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";
import { Textarea } from "@/ui/textarea";
import { toast } from "@/ui/toast";

// The calculation reads no name, so a fixed one keeps a renamed statistic from asking again.
const PREVIEW_NAME = "statistic";

const keys = ["name", "expression", "unit", "description"] as const;
const clashKeys = ["expression", "unit", "description"] as const;

function fieldsOf(statistic: DerivedValue | undefined) {
	return {
		name: statistic?.name ?? "",
		expression: statistic?.expression ?? "",
		unit: statistic?.unit ?? "",
		description: statistic?.description ?? "",
	};
}

export function CustomStatisticPanel() {
	const { t } = useLingui();
	const target = useCustomStatisticPanel((state) => state.target);
	const close = useCustomStatisticPanel((state) => state.close);
	const session = useCustomStatisticPanel((state) => state.session);
	const pathname = useRouterState({
		select: (state) => state.location.pathname,
	});
	// Where this opening began. A navigation away with input asks through the blocker; one
	// with none, which the blocker lets through, closes the panel, so it never saves from
	// a page that offers no Add.
	const openedOn = useRef<{ session: number; pathname: string } | null>(null);
	useEffect(() => {
		if (target === null) return;
		if (openedOn.current?.session !== session) {
			openedOn.current = { session, pathname };
			return;
		}
		if (pathname !== openedOn.current.pathname && !unsavedNow.current)
			close(session);
	}, [target, session, pathname, close]);
	// Outlives `target` so the title and form do not change as the close animation plays.
	const [shown, setShown] = useState(target);
	if (target !== null && target !== shown) setShown(target);
	const returnTo = useRef<string>(undefined);
	// Whether the editor of `session` found its statistic gone; another editor's late
	// Reload must not set it for this one.
	const goneRef = useRef({ session: 0, gone: false });
	const reloadRef = useRef<Promise<void>>(undefined);
	const [unsaved, setUnsaved] = useState(false);
	// Read when a navigation asks, which may come before the next render.
	const unsavedNow = useRef(false);
	const reportUnsaved = useCallback((next: boolean) => {
		unsavedNow.current = next;
		setUnsaved(next);
	}, []);
	const blocker = useBlocker({
		shouldBlockFn: ({ current, next }) =>
			unsavedNow.current && current.pathname !== next.pathname,
		withResolver: true,
		enableBeforeUnload: false,
		// The panel is mounted on every page, and a registered blocker makes every
		// navigation in the app wait on it.
		disabled: !unsaved,
	});
	const [asking, setAsking] = useState(false);
	// The opening whose save is being sent; one sent before Back discarded its panel
	// must not lock or close a panel opened since.
	const [submittingIn, setSubmittingIn] = useState<number | null>(null);
	const submitting = submittingIn === session;
	// The drawer returns the focus after Discard; the question must not take it back.
	const discarding = useRef(false);
	// A tab that no longer writes the network drops the panel, as Discard does.
	const demoted =
		useDraftAccessOf({
			project: target?.project ?? "",
			name: target?.name ?? "",
		}) === "reader";
	const settleDemoted = useEffectEvent(() => {
		setAsking(false);
		if (blocker.status === "blocked") {
			unsavedNow.current = false;
			blocker.proceed();
		} else close(session);
	});
	useEffect(() => {
		if (demoted) settleDemoted();
	}, [demoted]);
	const nameId = useId();
	const requestClose = () => {
		if (submitting) return;
		if (unsaved) {
			discarding.current = false;
			setAsking(true);
		} else close();
	};
	return (
		<>
			<Drawer
				open={target !== null}
				swipeDirection="right"
				onOpenChange={(next, { reason, event }) => {
					if (reason === "escape-key" && event.defaultPrevented) return;
					if (!next) requestClose();
				}}
				onOpenChangeComplete={(open) => {
					if (open) return;
					// A save redraws the place it opened from for the new version, which can land
					// after the drawer gave the focus back, leaving it on the page itself.
					// An edit asks for its statistic's Actions button instead.
					if (shown?.editing !== undefined) return;
					setTimeout(() => {
						const active = document.activeElement;
						if (active === null || active === document.body)
							addCustomStatisticButton()?.focus();
					});
				}}
			>
				<DrawerContent
					initialFocus={() => document.getElementById(nameId)}
					finalFocus={() => {
						if (shown === null) return false;
						const { project, name: network, editing } = shown;
						const statistic = returnTo.current ?? editing;
						returnTo.current = undefined;
						askWhenSettled(reloadRef.current, () => {
							const missing =
								goneRef.current.session === session && goneRef.current.gone;
							goneRef.current = { session, gone: false };
							return editing === undefined || statistic === undefined || missing
								? { kind: "add", project, network }
								: { kind: "actions", project, network, statistic };
						});
						return false;
					}}
				>
					<DrawerHeader>
						<DrawerTitle>
							{shown?.editing === undefined
								? t`Add custom statistic`
								: t`Edit custom statistic`}
						</DrawerTitle>
						<DrawerClose
							disabled={submitting}
							render={
								<Button
									id={`${nameId}-close`}
									variant="ghost"
									size="icon"
									aria-label={t`Close`}
								/>
							}
						>
							<XIcon />
						</DrawerClose>
					</DrawerHeader>
					{shown !== null && (
						<CustomStatisticPanelGone
							key={`${session}/${shown.project}/${shown.name}/${shown.editing ?? ""}`}
							onGone={() => {
								toast.add({
									title: t`${shown.name} no longer exists.`,
									type: "error",
								});
								close(session);
							}}
						>
							<CustomStatisticLoader
								project={shown.project}
								name={shown.name}
								editing={shown.editing}
								nameId={nameId}
								session={session}
								goneRef={goneRef}
								reloadRef={reloadRef}
								onUnsavedChange={reportUnsaved}
								onSubmittingChange={(next) =>
									setSubmittingIn((current) =>
										next ? session : current === session ? null : current,
									)
								}
								onCancel={requestClose}
								onDone={(statistic) => {
									returnTo.current = statistic;
									close(session);
								}}
							/>
						</CustomStatisticPanelGone>
					)}
				</DrawerContent>
			</Drawer>
			<DiscardDialog
				open={asking || blocker.status === "blocked"}
				finalFocus={() => !discarding.current}
				onKeep={() => {
					setAsking(false);
					blocker.reset?.();
				}}
				onDiscard={() => {
					discarding.current = true;
					setAsking(false);
					// A navigation goes first, and closes the panel once it lands: closing now would
					// drop the blocker while the history is still moving.
					if (blocker.status === "blocked") {
						unsavedNow.current = false;
						blocker.proceed();
					} else close();
				}}
			/>
		</>
	);
}

interface FormProps {
	nameId: string;
	session: number;
	goneRef: { current: { session: number; gone: boolean } };
	reloadRef: { current: Promise<void> | undefined };
	onUnsavedChange: (unsaved: boolean) => void;
	onSubmittingChange: (submitting: boolean) => void;
	onCancel: () => void;
	onDone: (statistic: string) => void;
}

function CustomStatisticLoader({
	project,
	name,
	...props
}: FormProps & { project: string; name: string; editing?: string }) {
	const { t } = useLingui();
	const network = useQuery(networkOverviewQueryOptions(project, name));
	if (isGone(network.error)) throw notFound();
	if (network.data !== undefined)
		return <CustomStatisticForm network={network.data} {...props} />;
	if (network.error)
		return (
			<div className="p-4">
				<ReadFailed
					title={t`Couldn't read the network.`}
					error={network.error}
					onRetry={() => void network.refetch()}
				/>
			</div>
		);
	return (
		<div className="flex flex-col gap-3 p-4">
			<Skeleton className="h-11 w-full" />
			<Skeleton className="h-20 w-full" />
		</div>
	);
}

function CustomStatisticForm({
	network,
	editing,
	nameId,
	session,
	goneRef,
	reloadRef,
	onUnsavedChange,
	onSubmittingChange,
	onCancel,
	onDone,
}: FormProps & { network: Network; editing?: string }) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const { project, name: networkName } = network;
	const {
		base,
		refusal,
		reloading,
		reloadBase: reload,
		save,
	} = useSaveCustomStatistics(network);
	const versions = useNetworkVersions(project, networkName);
	// A warehouse keeping one version gives it an id but numbers every version 1.
	const history = useQuery(getGetCapabilitiesQueryOptions()).data
		?.network_history.is_available;
	const unversioned = base.version === undefined || history === false;
	const number =
		history === true
			? versions.data?.items.find((each) => each.version_id === base.version)
					?.version_number
			: undefined;
	const index =
		editing === undefined
			? base.derived.length
			: base.derived.findIndex((each) => each.name === editing);
	// Once Reload has found the statistic missing, one of that name read later is another's.
	const [missed, setMissed] = useState(false);
	const gone = index === -1 || missed;
	const [opened] = useState(() => fieldsOf(base.derived[index]));
	const [initial, setInitial] = useState(opened);
	const [changedElsewhere, setChangedElsewhere] = useState(false);
	// The save this form made moves the network past `base`; that is not another's change.
	const [written, setWritten] = useState(false);
	const [savedNow, setSavedNow] = useState<ReturnType<typeof fieldsOf>>();
	// The fields a Reload found changed while the person's own edit stood; each stays
	// until their field matches the saved one.
	const [clashes, setClashes] = useState<
		Partial<Record<(typeof keys)[number], true>>
	>({});

	// An edit keeps a field the person left alone exactly as it was stored.
	const outgoing = (value: typeof opened): DerivedValue => {
		const stored = base.derived[index];
		const edited = (key: (typeof keys)[number]) =>
			editing === undefined ||
			stored === undefined ||
			value[key] !== initial[key];
		return {
			name: edited("name") ? value.name.trim() : (stored?.name ?? ""),
			expression: edited("expression")
				? value.expression
				: (stored?.expression ?? ""),
			unit: edited("unit") ? value.unit.trim() : stored?.unit,
			description: edited("description")
				? value.description.trim()
				: stored?.description,
		};
	};

	const form = useForm({
		defaultValues: opened,
		onSubmit: async ({ value }) => {
			const statistic = outgoing(value);
			onSubmittingChange(true);
			try {
				const saved = await save(
					editing === undefined
						? [...base.derived, statistic]
						: base.derived.map((each, at) => (at === index ? statistic : each)),
					editing === undefined
						? t`Add custom statistic ${statistic.name}`
						: t`Edit custom statistic ${statistic.name}`,
					t`Custom statistic saved`,
				);
				if (saved) {
					track("custom_statistic_saved");
					setWritten(true);
					onDone(statistic.name);
				}
			} finally {
				onSubmittingChange(false);
			}
		},
	});
	const values = useStore(form.store, (state) => state.values);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
	// Stored whitespace is part of the text, so an edit compares exactly; an Add holds
	// input only when a field holds something other than whitespace.
	const unsaved = keys.some((key) =>
		editing === undefined
			? values[key].trim() !== initial[key].trim()
			: values[key] !== initial[key],
	);
	useEffect(() => onUnsavedChange(unsaved), [unsaved, onUnsavedChange]);
	useEffect(() => () => onUnsavedChange(false), [onUnsavedChange]);
	// The drawer opened before the network was read, so it gave the focus to Close or held
	// it itself; the name field takes it now, unless the person has moved it.
	useEffect(() => {
		// An edit opens on its name field and keeps it.
		if (editing !== undefined) return;
		const field = document.getElementById(nameId);
		const active = document.activeElement;
		if (
			active === null ||
			active === document.body ||
			active.id === `${nameId}-close` ||
			active === field?.closest('[role="dialog"]')
		)
			field?.focus();
	}, [nameId, editing]);

	useEffect(() => {
		goneRef.current = { session, gone };
	}, [gone, goneRef, session]);

	const mergeFresh = async () => {
		const fresh = await reload();
		if (fresh === undefined) return;
		setChangedElsewhere(false);
		const held = fresh.derived.find((each) => each.name === editing);
		const missing = editing !== undefined && (held === undefined || missed);
		goneRef.current = { session, gone: missing };
		if (missing) setMissed(true);
		if (held === undefined || missed) {
			setSavedNow(undefined);
			setClashes({});
			return;
		}
		const saved = fieldsOf(held);
		setSavedNow(saved);
		if (!keys.some((key) => saved[key] !== initial[key])) return;
		const clashing = { ...clashes };
		for (const key of keys) {
			const own = form.getFieldValue(key);
			if (own === initial[key]) form.setFieldValue(key, saved[key]);
			else if (saved[key] !== initial[key] && own !== saved[key])
				clashing[key] = true;
		}
		setClashes(clashing);
		setInitial(saved);
		setChangedElsewhere(true);
	};
	const reloadBase = () => {
		const run = mergeFresh();
		reloadRef.current = run;
		void run.finally(() => {
			if (reloadRef.current === run) reloadRef.current = undefined;
		});
	};

	const held = nameInUse(
		values.name,
		base.derived.filter((_, at) => at !== index).map((each) => each.name),
	);
	const nameError =
		held === undefined
			? undefined
			: t`A custom statistic named ${held} already exists.`;
	const {
		check,
		others,
		canSave: checked,
		refused,
		answeredAt,
		failed: checkFailed,
		retry: checkAgain,
	} = useStatisticCheck(
		{ project, name: networkName, version_id: base.version },
		base.derived.filter((_, at) => at !== index),
		values.expression,
	);
	// The check reads the network's newest version, so a refusal may come from a version
	// past the one the save names: the network is read again to see.
	useEffect(() => {
		if (refused && answeredAt > 0)
			void queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey(project, networkName),
				exact: true,
			});
	}, [refused, answeredAt, queryClient, project, networkName]);
	const moved =
		!written &&
		!submitting &&
		base.version !== undefined &&
		network.version_id != null &&
		network.version_id !== base.version;
	const stored = base.derived[index];
	const sent = outgoing(values);
	const differs =
		stored === undefined ||
		keys.some((key) => (sent[key] ?? "") !== (stored[key] ?? ""));
	const shownRefusal: DialogRefusal | undefined =
		refusal ?? (moved ? { stale: true } : undefined);
	const canSave =
		values.name.trim() !== "" &&
		nameError === undefined &&
		!gone &&
		(editing === undefined || differs) &&
		checked &&
		!shownRefusal?.stale &&
		!reloading &&
		!submitting;

	let saves: string;
	if (!base.hasResults) {
		if (unversioned) saves = t`Saves the network`;
		else
			saves =
				number === undefined
					? t`Saves a new version`
					: t`Saves v${i18n.number(number + 1)}`;
	} else if (unversioned) saves = t`Saves the network; the results are kept`;
	else
		saves =
			number === undefined
				? t`Saves a new version; the results are kept`
				: t`Saves v${i18n.number(number + 1)}; the results are kept`;

	return (
		<form
			noValidate
			className="flex min-h-0 flex-1 flex-col"
			onSubmit={(event) => {
				event.preventDefault();
				if (canSave) void form.handleSubmit();
			}}
		>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-5 p-4">
					{shownRefusal !== undefined && (
						<RefusalNotice
							name={networkName}
							refusal={shownRefusal}
							onReload={reloadBase}
							busy={reloading || submitting}
						/>
					)}
					{changedElsewhere && (
						<RefusalNotice
							name={networkName}
							refusal={{
								stale: false,
								detail: t`${editing} changed in the saved network. Fields you have not edited now show its saved values.`,
							}}
						/>
					)}
					{clashKeys.map((key) => {
						if (
							savedNow === undefined ||
							!clashes[key] ||
							values[key] === savedNow[key]
						)
							return null;
						const shownValue = savedNow[key] === "" ? "—" : savedNow[key];
						const detail = {
							expression: t`Saved expression is now: ${shownValue}`,
							unit: t`Saved unit is now: ${shownValue}`,
							description: t`Saved description is now: ${shownValue}`,
						}[key];
						return (
							<RefusalNotice
								key={key}
								name={networkName}
								refusal={{ stale: false, detail }}
							/>
						);
					})}
					{gone && (
						<RefusalNotice
							name={networkName}
							refusal={{
								stale: false,
								detail: t`${editing} is no longer in this network under that name.`,
							}}
						/>
					)}
					<form.Field name="name">
						{(field) => (
							<FloatingField
								htmlFor={nameId}
								label={t`name`}
								required
								invalid={nameError !== undefined}
								below={
									nameError !== undefined && (
										<FieldError id={`${nameId}-error`} className="text-xs">
											{nameError}
										</FieldError>
									)
								}
							>
								<Input
									id={nameId}
									className="h-11.5 rounded-lg px-3"
									autoComplete="off"
									aria-invalid={nameError !== undefined || undefined}
									aria-describedby={
										nameError === undefined ? undefined : `${nameId}-error`
									}
									disabled={submitting}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</FloatingField>
						)}
					</form.Field>
					<form.Field name="expression">
						{(field) => (
							<ExpressionEditor
								network={{
									project,
									name: networkName,
									framework: network.framework,
									version_id: base.version,
								}}
								mode="derived"
								label={t`expression`}
								required
								value={field.state.value}
								onChange={field.handleChange}
								{...(submitting && { readOnly: true as const })}
								onBlur={field.handleBlur}
								check={check}
							/>
						)}
					</form.Field>
					{checkFailed && (
						<div className="-mt-3">
							<Button
								type="button"
								variant="link"
								size="xs"
								className="px-0"
								onClick={checkAgain}
							>
								{t`Check again`}
							</Button>
						</div>
					)}
					{others.length > 0 && (
						<div className="-mt-3 flex flex-col items-start gap-1">
							<ul
								role="alert"
								className="flex flex-col gap-1 text-destructive text-xs"
							>
								{others.map(({ name: owner, message }) => (
									<li key={`${owner}:${message}`}>
										{t`${owner} holds an error: ${message}`}
									</li>
								))}
							</ul>
							{!shownRefusal?.stale && (
								<Button
									type="button"
									variant="link"
									size="xs"
									className="px-0"
									disabled={reloading || submitting}
									onClick={reloadBase}
								>
									{t`Reload`}
								</Button>
							)}
						</div>
					)}
					<div className="grid grid-cols-2 gap-3">
						<form.Field name="unit">
							{(field) => (
								<FloatingField
									htmlFor={`${nameId}-unit`}
									label={t`unit`}
									invalid={false}
								>
									<Input
										id={`${nameId}-unit`}
										className="h-11.5 rounded-lg px-3"
										autoComplete="off"
										disabled={submitting}
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(event) => field.handleChange(event.target.value)}
									/>
								</FloatingField>
							)}
						</form.Field>
					</div>
					<form.Field name="description">
						{(field) => (
							<FloatingField
								htmlFor={`${nameId}-description`}
								label={t`description`}
								invalid={false}
							>
								<Textarea
									id={`${nameId}-description`}
									className="rounded-lg px-3 py-3"
									disabled={submitting}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</FloatingField>
						)}
					</form.Field>
					<CustomStatisticPreview
						project={project}
						networkName={networkName}
						version={base.version}
						runId={base.runId}
						hasResults={base.hasResults}
						name={values.name.trim()}
						unit={values.unit.trim()}
						expression={values.expression}
						checked={checked}
					/>
				</div>
			</ScrollArea>
			<DrawerFooter className="flex-row items-center justify-between gap-2.5 border-t pt-3 pb-3">
				<span className="text-foreground-secondary text-xs">{saves}</span>
				<div className="flex gap-2">
					<Button
						type="button"
						variant="outline"
						disabled={submitting}
						onClick={onCancel}
					>
						{t`Cancel`}
					</Button>
					<Button type="submit" disabled={!canSave}>
						{t`Save`}
					</Button>
				</div>
			</DrawerFooter>
		</form>
	);
}

function CustomStatisticPreview({
	project,
	networkName,
	version,
	runId,
	hasResults,
	name,
	unit,
	expression,
	checked,
}: {
	project: string;
	networkName: string;
	version: string | undefined;
	runId: string | undefined;
	hasResults: boolean;
	name: string;
	unit: string;
	expression: string;
	checked: boolean;
}) {
	const { t, i18n } = useLingui();
	const readable = hasResults;
	const saved = useQuery({
		...derivedValuesQueryOptions(project, networkName, version, runId, {
			computing: false,
			probeFailed: false,
		}),
		enabled: readable,
	});
	const solve = useQuery({
		...getGetRunQueryOptions(runId ?? ""),
		enabled: runId !== undefined,
	});
	const versions = useNetworkVersions(project, networkName);
	const solveNumber = versions.data?.items.find(
		(each) => each.version_id === solve.data?.output_version_id,
	)?.version_number;
	// The run as well as the version: a warehouse that keeps no versions gives a new
	// solve the version it already had, so the version alone would show the old value.
	const results = runId ?? version;
	const [previewed, setPreviewed] = useState<{
		expression: string;
		version: string | undefined;
		results: string | undefined;
	}>();
	const isPreviewed =
		previewed?.expression === expression &&
		previewed.version === version &&
		previewed.results === results;
	// A failed read leaves the value to Preview.
	const sized = saved.data !== undefined || saved.isError;
	const live = saved.data?.is_live === true;
	const asked = checked && sized && (live || isPreviewed);
	const calculation = useQuery({
		queryKey: [
			...getCalculateNetworkDerivedValuesMutationKey(),
			project,
			networkName,
			version,
			{ results },
			expression,
		],
		queryFn: ({ signal }) =>
			calculateNetworkDerivedValues(
				project,
				networkName,
				{ derived_values: [{ name: PREVIEW_NAME, expression }] },
				version === undefined ? undefined : { version },
				{ signal },
			),
		enabled: readable && asked,
		staleTime: "static",
		retry: false,
		refetchInterval: ({ state }) =>
			state.data?.measures_computing.length ? RUN_POLL_MS : false,
	});
	const result = calculation.data?.derived_values[0];
	const computing = (calculation.data?.measures_computing.length ?? 0) > 0;
	const quiet = (text: string) => (
		<p className="text-foreground-secondary text-sm">{text}</p>
	);
	let body: ReactNode;
	if (!hasResults)
		body = quiet(t`The value shows once the network has results.`);
	else if (!asked) body = quiet("—");
	else if (calculation.error)
		body = (
			<div className="flex flex-wrap items-center gap-x-2">
				<p className="text-destructive text-sm">
					{problemOf(calculation.error)?.detail ??
						t`Couldn't work out the value.`}
				</p>
				{live && (
					<Button
						type="button"
						variant="link"
						size="xs"
						className="px-0"
						disabled={calculation.isFetching}
						onClick={() => void calculation.refetch()}
					>
						{t`Try again`}
					</Button>
				)}
			</div>
		);
	else if (calculation.data === undefined || result === undefined)
		body = quiet(t`Working out…`);
	else if (
		computing &&
		(result.problem !== null || result.value?.rows.length === 0)
	)
		body = quiet(t`Still being worked out`);
	else if (result.problem)
		body = <p className="text-destructive text-sm">{result.problem.message}</p>;
	else if (result.value === null) body = quiet("—");
	else
		body = (
			<CustomStatisticValue
				name={name === "" ? t`Value` : name}
				unit={unit}
				value={result.value}
				timesteps={calculation.data.timesteps}
			/>
		);
	return (
		<section
			aria-label={t`Value`}
			aria-busy={calculation.isFetching}
			className="flex flex-col gap-1 rounded-lg border bg-background px-3.5 py-3"
		>
			{runId !== undefined && (
				<p className="text-foreground-secondary text-xs">
					{solveNumber === undefined
						? t`Value from the solve`
						: t`Value from the solve of v${i18n.number(solveNumber)}`}
				</p>
			)}
			<div role="status">{body}</div>
			{readable &&
				sized &&
				(live ? (
					<p className="text-foreground-secondary text-xs">
						{t`Updates as you type`}
					</p>
				) : (
					<div>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={
								!checked ||
								calculation.isFetching ||
								(isPreviewed && !calculation.isError)
							}
							onClick={() => {
								if (isPreviewed) void calculation.refetch();
								else setPreviewed({ expression, version, results });
							}}
						>
							{t`Preview`}
						</Button>
					</div>
				))}
		</section>
	);
}
