import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import {
	isNotFound,
	notFound,
	useBlocker,
	useRouterState,
} from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type {
	DerivedValue,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsQueryKey,
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	useWriteNetworkDerivedValues,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	calculateRunDerivedValues,
	getGetRunQueryKey,
	getGetRunQueryOptions,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	Component,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { DiscardDialog } from "@/features/component-panel/discard-dialog";
import { ExpressionEditor } from "@/features/expressions/expression-editor";
import { FloatingField } from "@/features/forms/floating-field";
import { nameInUse } from "@/features/forms/names";
import { ReadFailed } from "@/features/networks/read-failed";
import { RefusalNotice } from "@/features/networks/refusal-notice";
import { useNetworkVersions } from "@/features/networks/use-network-versions";
import { useStaleReload } from "@/features/networks/use-stale-reload";
import {
	type DialogRefusal,
	ifMatch,
	isGone,
	networkOverviewQueryOptions,
	refusalOf,
} from "@/features/networks/utils";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { CustomStatisticValue } from "@/features/statistics/custom-statistic-value";
import { derivedValuesQueryOptions } from "@/features/statistics/derived-values";
import { useCustomStatisticPanel } from "@/features/statistics/use-custom-statistic-panel";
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

export function CustomStatisticPanel() {
	const { t } = useLingui();
	const target = useCustomStatisticPanel((state) => state.target);
	const opener = useCustomStatisticPanel((state) => state.opener);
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
					setTimeout(() => {
						const active = document.activeElement;
						if (active === null || active === document.body)
							addCustomStatisticButton(opener)?.focus();
					});
				}}
			>
				<DrawerContent
					initialFocus={() => document.getElementById(nameId)}
					finalFocus={() => addCustomStatisticButton(opener)}
				>
					<DrawerHeader>
						<DrawerTitle>{t`Add custom statistic`}</DrawerTitle>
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
					{target !== null && (
						<CustomStatisticPanelGone
							key={`${session}/${target.project}/${target.name}`}
							onGone={() => {
								toast.add({
									title: t`${target.name} no longer exists.`,
									type: "error",
								});
								close(session);
							}}
						>
							<CustomStatisticLoader
								project={target.project}
								name={target.name}
								nameId={nameId}
								onUnsavedChange={reportUnsaved}
								onSubmittingChange={(next) =>
									setSubmittingIn((current) =>
										next ? session : current === session ? null : current,
									)
								}
								onCancel={requestClose}
								onDone={() => close(session)}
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
	onUnsavedChange: (unsaved: boolean) => void;
	onSubmittingChange: (submitting: boolean) => void;
	onCancel: () => void;
	onDone: () => void;
}

/**
 * The panel lives in the shell, so a not-found thrown by one of its reads would replace
 * the whole app with the shell's not-found page, and the panel would throw it again on
 * the next page. A not-found below this closes the panel instead.
 */
class CustomStatisticPanelGone extends Component<
	{ onGone: () => void; children: ReactNode },
	{ gone: boolean; error: unknown }
> {
	state = { gone: false, error: undefined as unknown };

	static getDerivedStateFromError(error: unknown) {
		return isNotFound(error) ? { gone: true } : { error };
	}

	componentDidCatch(error: unknown) {
		if (isNotFound(error)) this.props.onGone();
	}

	render() {
		if (this.state.error !== undefined) throw this.state.error;
		return this.state.gone ? null : this.props.children;
	}
}

function CustomStatisticLoader({
	project,
	name,
	...props
}: FormProps & { project: string; name: string }) {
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

// Resolves once the network is read again, so the card and the tab show the new
// statistic as the panel closes.
async function refresh(
	queryClient: QueryClient,
	project: string,
	name: string,
) {
	for (const queryKey of [
		getListNetworkVersionsQueryKey(project, name),
		getListAllNetworksQueryKey(),
		getListNetworksQueryKey(project),
	])
		void queryClient.invalidateQueries({ queryKey });
	// An unversioned warehouse reads the values under one key, which a save leaves as it
	// was. A read of it still in flight with no data would be joined by the refetch and
	// answer the list before the save, so it is cancelled first.
	const values = [getGetNetworkDerivedValueResultsQueryKey(project, name)[0]];
	await queryClient.cancelQueries({ queryKey: values });
	await Promise.all([
		queryClient.invalidateQueries({ queryKey: values }, { throwOnError: true }),
		queryClient.invalidateQueries(
			{ queryKey: getGetNetworkQueryKey(project, name) },
			{ throwOnError: true },
		),
	]);
}

function CustomStatisticForm({
	network,
	nameId,
	onUnsavedChange,
	onSubmittingChange,
	onCancel,
	onDone,
}: FormProps & { network: Network }) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const { project, name: networkName } = network;
	// The If-Match version and the list it holds, taken when the panel opens and replaced
	// only by Reload: a background refetch must not move the save to a version unseen.
	const [base, setBase] = useState(() => ({
		version: network.version_id ?? undefined,
		derived: network.derived_values ?? [],
		runId: network.results_run_id ?? undefined,
	}));
	const { refusal, refuse, reload, reloading } = useStaleReload(
		network,
		async () => undefined,
	);
	const write = useWriteNetworkDerivedValues({
		request: { headers: ifMatch(base.version) },
	});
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

	// The save has landed, so a page that cannot be read again is said, not refused.
	const refreshOrSay = async (): Promise<boolean> => {
		try {
			await refresh(queryClient, project, networkName);
			return true;
		} catch {
			const id: string = toast.add({
				title: t`Saved the custom statistic, but couldn't refresh the page.`,
				type: "error",
				actionProps: {
					children: t`Reload`,
					onClick: () => {
						toast.close(id);
						void refreshOrSay();
					},
				},
			});
			return false;
		}
	};

	const form = useForm({
		defaultValues: { name: "", expression: "", unit: "", description: "" },
		onSubmit: async ({ value }) => {
			const statistic: DerivedValue = {
				name: value.name.trim(),
				expression: value.expression,
				unit: value.unit.trim(),
				description: value.description.trim(),
			};
			refuse(undefined);
			onSubmittingChange(true);
			try {
				try {
					await write.mutateAsync({
						project,
						name: networkName,
						data: {
							derived_values: [...base.derived, statistic],
							title: t`Add custom statistic ${statistic.name}`,
						},
					});
				} catch (error) {
					refuse(
						refusalOf(
							error,
							t`Could not save the custom statistic. Try again.`,
						),
					);
					return;
				}
				if (await refreshOrSay())
					toast.add({ title: t`Custom statistic saved`, type: "success" });
				onDone();
			} finally {
				onSubmittingChange(false);
			}
		},
	});
	const values = useStore(form.store, (state) => state.values);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
	const unsaved = Object.values(values).some((each) => each.trim() !== "");
	useEffect(() => onUnsavedChange(unsaved), [unsaved, onUnsavedChange]);
	useEffect(() => () => onUnsavedChange(false), [onUnsavedChange]);
	// The drawer opened before the network was read, so it gave the focus to Close or held
	// it itself; the name field takes it now, unless the person has moved it.
	useEffect(() => {
		const field = document.getElementById(nameId);
		const active = document.activeElement;
		if (
			active === null ||
			active === document.body ||
			active.id === `${nameId}-close` ||
			active === field?.closest('[role="dialog"]')
		)
			field?.focus();
	}, [nameId]);

	const held = nameInUse(
		values.name,
		base.derived.map((each) => each.name),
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
		base.derived,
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
		base.version !== undefined &&
		network.version_id != null &&
		network.version_id !== base.version;
	const shownRefusal: DialogRefusal | undefined =
		refusal ?? (moved ? { stale: true } : undefined);
	const canSave =
		values.name.trim() !== "" &&
		nameError === undefined &&
		checked &&
		!shownRefusal?.stale &&
		!reloading &&
		!submitting;

	const reloadBase = async () => {
		const fresh = await reload();
		if (fresh === undefined) return;
		setBase({
			version: fresh.network.version_id ?? undefined,
			derived: fresh.network.derived_values ?? [],
			runId: fresh.network.results_run_id ?? undefined,
		});
	};

	let saves: string;
	if (base.runId === undefined) {
		if (unversioned) saves = t`Saves the network`;
		else
			saves =
				number === undefined
					? t`Saves a new version`
					: t`Saves v${i18n.number(number + 1)}`;
	} else if (unversioned)
		saves = t`Saves the network; the solve's results are kept`;
	else
		saves =
			number === undefined
				? t`Saves a new version; the solve's results are kept`
				: t`Saves v${i18n.number(number + 1)}; the solve's results are kept`;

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
							onReload={() => void reloadBase()}
							busy={reloading || submitting}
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
									onClick={() => void reloadBase()}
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
	name,
	unit,
	expression,
	checked,
}: {
	project: string;
	networkName: string;
	version: string | undefined;
	runId: string | undefined;
	name: string;
	unit: string;
	expression: string;
	checked: boolean;
}) {
	const { t, i18n } = useLingui();
	const readable = runId !== undefined;
	const saved = useQuery({
		...derivedValuesQueryOptions(project, networkName, version, runId, {
			computing: false,
			probeFailed: false,
		}),
		enabled: readable,
	});
	const solve = useQuery({
		...getGetRunQueryOptions(runId ?? ""),
		enabled: readable,
	});
	const versions = useNetworkVersions(project, networkName);
	const solveNumber = versions.data?.items.find(
		(each) => each.version_id === solve.data?.output_version_id,
	)?.version_number;
	const [previewed, setPreviewed] = useState<{
		expression: string;
		runId: string | undefined;
		version: string | undefined;
	}>();
	const isPreviewed =
		previewed?.expression === expression &&
		previewed.runId === runId &&
		previewed.version === version;
	// A failed read leaves the value to Preview.
	const sized = saved.data !== undefined || saved.isError;
	const live = saved.data?.is_live === true;
	const asked = checked && sized && (live || isPreviewed);
	const calculation = useQuery({
		queryKey: [
			`${getGetRunQueryKey(runId ?? "")[0]}/derived-values:calculate`,
			version,
			expression,
		],
		queryFn: ({ signal }) =>
			calculateRunDerivedValues(
				runId ?? "",
				{ derived_values: [{ name: PREVIEW_NAME, expression }] },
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
	if (runId === undefined) body = quiet(t`The value shows after a solve.`);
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
								else setPreviewed({ expression, runId, version });
							}}
						>
							{t`Preview`}
						</Button>
					</div>
				))}
		</section>
	);
}
