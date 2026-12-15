import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import type {
	Network,
	NetworkMethodPage,
	Run,
	RunCreate,
	RunCreateSolveParams,
	RunMethod,
	SolveOption,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import {
	createRun,
	getListNetworkMethodsQueryKey,
	getListNetworkMethodsQueryOptions,
	getListRunsQueryKey,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { BOXED } from "@/features/component-panel/constants";
import { PanelRow } from "@/features/component-panel/panel-row";
import {
	holdHandover,
	writeRefusal,
	writesNetwork,
} from "@/features/drafts/draft-lock";
import { useWritesNetwork } from "@/features/drafts/use-writes-network";
import { FieldHelp } from "@/features/forms/field-help";
import { hasFieldHelp } from "@/features/forms/utils";
import {
	claimRunEnd,
	runEndProperties,
} from "@/features/product-tips/run-outcome";
import { track } from "@/features/product-tips/track";
import { RECENT_RUNS } from "@/features/runs/constants";
import { ItemsSelect } from "@/features/runs/items-select";
import { SolveAdvanced } from "@/features/runs/solve-advanced";
import { SolveOptionField } from "@/features/runs/solve-option-field";
import { SolveOptionsSummary } from "@/features/runs/solve-options-summary";
import {
	blockingCondition,
	choiceFor,
	controlOf,
	findSolverOption,
	frameworkMethodsQueryOptions,
	isInFlight,
	latestRunQueryOptions,
	layOutOptions,
	networkRunsQueryOptions,
	optionGroups,
	problemOfChoice,
	recentRunsQueryOptions,
	repeatedRun,
	type SolveChoice,
	sameParams,
	shortId,
	solveParams,
	solveRefusal,
	valueLabelOf,
	withoutFixes,
} from "@/features/runs/utils";
import { problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { FieldError, FieldGroup } from "@/ui/field";
import {
	CustomSavePlay,
	Loader2Icon,
	PlayIcon,
	TriangleAlertIcon,
} from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

// How long a set point notice waits for the save's own notice to land above it, whose read
// may never settle.
const ANNOUNCED_WAIT_MS = 2000;

// A run is reported once across every form: a page can claim a run the header started.
const reportedRuns = new WeakMap<QueryClient, Set<string>>();

export interface Post {
	key: string;
	versionId?: string;
	posting?: boolean;
	// A POST with `key` ended without an answer, so it may have started a run.
	unconfirmed?: boolean;
	// The ids of the runs on `versionId` before `key` was first sent; undefined when
	// they could not be read.
	known?: string[];
	// What `key` first sent, to tell its run from another.
	sent?: {
		method: string;
		params: RunCreateSolveParams | undefined;
	};
	// Whether the save before the POST that first sent `key` made a version.
	savedFirst?: boolean;
	// The methods read of the version a save made, whose warnings are shown once, when a
	// run on that version is confirmed, after the save's own notice so as to sit above it.
	judged?: {
		version: string;
		methods: Promise<NetworkMethodPage | undefined>;
		announced: Promise<unknown>;
	};
}

// What the Solve page would post, with the definition of the method it read; the dialog
// sends it as it is, whatever definitions it reads itself.
export interface Chosen {
	method: RunMethod;
	request: RunCreate | undefined;
	// Once the dialog's solve has started a run.
	onStarted?: () => void;
}

type Choice = { method: string; params: SolveChoice };

// Saves the draft before the solve, which then solves the version it saved.
export interface SaveFirst {
	heading: string;
	description?: string;
	fields: ReactNode;
	disabled: boolean;
	busy: boolean;
	// Resolves to the version to solve (the base when the save changed nothing; `saved`
	// is whether a version was written), or undefined when the save did not land.
	// `announced` settles once the save's own notice is shown.
	save: () => Promise<
		| { version: string; saved: boolean; announced?: Promise<unknown> }
		| undefined
	>;
	onSaveOnly: () => void;
	// Whether the save or the solve after it is being sent.
	onSubmittingChange: (submitting: boolean) => void;
	onSolved: () => void;
}

// The page's form solves the network's current version, whichever it is, where a
// dialog's solves the version it opened on.
export interface OnPage {
	// The open draft, which Save and solve saves before it solves with the page's options;
	// without them, as when the page could not read the methods, it asks for them.
	// `unsavable` holds a series cell that is not a number, which keeps Save off.
	draft: { count: number; stale: boolean; unsavable?: boolean } | undefined;
	saveAndSolve: (chosen: Chosen | undefined) => void;
}

const componentsIn = (network: Network | undefined) =>
	network?.component_counts == null
		? undefined
		: Object.values(network.component_counts).reduce(
				(sum, count) => sum + count,
				0,
			);

function solverOf(run: Run, options: readonly SolveOption[]) {
	const option = findSolverOption(options);
	const value = option && (run.solve_params[option.name] ?? option.default);
	return typeof value === "string" ? value.toLowerCase() : undefined;
}

const entriesIn = (value: unknown) =>
	Array.isArray(value)
		? value.length
		: value !== null && typeof value === "object"
			? Object.keys(value).length
			: 0;

/** How a run was set up, by option name and count: never a value someone typed. */
function setUpOf(run: Run, options: readonly SolveOption[]) {
	const params = run.solve_params;
	const named = (name: string) =>
		options.find((option) => option.name === name);
	const ticked = (name: string): "yes" | "no" | undefined => {
		const option = named(name);
		if (option === undefined) return undefined;
		return (params[name] ?? option.default) === true ? "yes" : "no";
	};
	const algorithm = named("algorithm");
	const algorithmValue = algorithm && (params.algorithm ?? algorithm.default);
	const layout = layOutOptions(options);
	const changed = (layout.advanced ? layout.rest : []).filter(
		(option) =>
			controlOf(option) !== "rows" &&
			params[option.name] !== undefined &&
			params[option.name] !== option.default,
	).length;
	const custom = options
		.filter((option) => controlOf(option) === "rows")
		.reduce((sum, option) => sum + entriesIn(params[option.name]), 0);
	const capacities = ticked("fix_optimal_capacities");
	const dispatch = ticked("fix_optimal_dispatch");
	return {
		...(typeof algorithmValue === "string" && {
			algorithm: algorithmValue.toLowerCase(),
		}),
		...(capacities && { fix_capacities: capacities }),
		...(dispatch && { fix_dispatch: dispatch }),
		...(layout.advanced && { advanced_changed: changed }),
		...(custom > 0 && { custom_options: custom }),
	};
}

export function SolveFormSkeleton({
	children,
	footer,
}: {
	children?: ReactNode;
	footer?: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-4">
			{children}
			<Skeleton className="h-14" />
			<Skeleton className="h-14" />
			<Skeleton className="h-24 rounded-xl" />
			{footer || <Skeleton className="h-10" />}
		</div>
	);
}

export function SolveForm({
	project,
	name,
	post,
	onDone = () => {},
	onStarted,
	saveFirst,
	chosen,
	onPage,
}: {
	project: string;
	name: string;
	post: Post;
	onDone?: () => void;
	onStarted?: () => void;
	saveFirst?: SaveFirst;
	// Shown as a summary and solved as they are, in place of the form.
	chosen?: Chosen;
	onPage?: OnPage;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const [pinned, setPinned] = useState(
		() =>
			queryClient.getQueryData<Network>(getGetNetworkQueryKey(project, name))
				?.version_id ?? undefined,
	);
	const versionId =
		(onPage === undefined ? pinned : undefined) ??
		network.data?.version_id ??
		"";
	const version = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, versionId),
		enabled: versionId !== "",
	});
	const framework = network.data?.framework;
	const methods = useQuery({
		...frameworkMethodsQueryOptions(framework ?? ""),
		enabled: framework !== undefined,
	});
	const latest = useQuery(latestRunQueryOptions(project, name));
	const n = version.data?.version_number;
	const declared = methods.data?.items;
	const settled =
		(declared !== undefined || methods.isError) &&
		(latest.data !== undefined || latest.isError);
	// A refetch of a read that failed with no data goes back to pending, as when
	// another view of it mounts: unmounting the form then would drop its alert.
	const [drawn, setDrawn] = useState(settled);
	if (settled && !drawn) setDrawn(true);

	return (
		<>
			{onPage === undefined && (
				<DialogHeader>
					<DialogTitle>{saveFirst?.heading ?? t`Solve ${name}?`}</DialogTitle>
					{saveFirst?.description !== undefined && (
						<DialogDescription>{saveFirst.description}</DialogDescription>
					)}
				</DialogHeader>
			)}
			{!drawn ? (
				<SolveFormSkeleton
					footer={
						onPage === undefined && (
							<DialogFooter>
								<Button
									type="button"
									variant="outline"
									size="lg"
									disabled={saveFirst?.busy === true}
									onClick={onDone}
								>
									{saveFirst === undefined ? t`Cancel` : t`Keep editing`}
								</Button>
								{saveFirst !== undefined && (
									<Button
										type="button"
										variant="outline"
										size="lg"
										disabled={saveFirst.disabled}
										onClick={saveFirst.onSaveOnly}
									>
										{t`Save only`}
									</Button>
								)}
							</DialogFooter>
						)
					}
				>
					{saveFirst?.fields}
				</SolveFormSkeleton>
			) : (
				<OptionsForm
					project={project}
					name={name}
					versionId={versionId}
					methods={declared ?? []}
					last={latest.data?.items[0]}
					resultsRunId={
						versionId === network.data?.version_id
							? network.data.results_run_id
							: undefined
					}
					post={post}
					framework={framework}
					components={componentsIn(network.data)}
					onMoved={setPinned}
					onDone={onDone}
					onStarted={onStarted ?? onDone}
					saveFirst={saveFirst}
					chosen={chosen}
					onPage={onPage}
					versionNumber={n}
				/>
			)}
		</>
	);
}

function OptionsForm({
	project,
	name,
	versionId,
	methods: declared,
	last,
	resultsRunId,
	post,
	framework,
	components,
	onMoved,
	onDone,
	onStarted,
	saveFirst,
	chosen,
	onPage,
	versionNumber,
}: {
	project: string;
	name: string;
	versionId: string;
	methods: RunMethod[];
	last: Run | undefined;
	resultsRunId: string | null | undefined;
	post: Post;
	framework: string | undefined;
	components: number | undefined;
	onMoved: (versionId: string | undefined) => void;
	onDone: () => void;
	onStarted: () => void;
	saveFirst: SaveFirst | undefined;
	chosen: Chosen | undefined;
	onPage: OnPage | undefined;
	versionNumber: number | undefined;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const availability = useQuery({
		...getListNetworkMethodsQueryOptions(project, name),
		staleTime: 0,
	});
	const runs = useQuery(networkRunsQueryOptions(project, name));
	// The page's Run card shows any live run among the recent ones, not only the newest.
	const recent = useQuery({
		...recentRunsQueryOptions(project, name),
		enabled: onPage !== undefined,
	});
	const [alert, setAlert] = useState<string>();
	const [refused, setRefused] = useState<{
		method: string;
		detail: string;
		version: string;
	}>();
	const [refusals, setRefusals] = useState<Record<string, string>>({});
	const [advanced, setAdvanced] = useState(false);
	const [group, setGroup] = useState<string>();
	// The page and the header's dialog can both hold this form.
	const uid = useId();
	// The save landed but the network moved on before the solve: nothing is left to try.
	const [overtaken, setOvertaken] = useState(false);
	const [methods] = useState(declared);
	const offered = methods.filter((each) => each.is_offered);
	const writes = useWritesNetwork({ project, name });

	const optionsOf = (method: string) =>
		methods.find((each) => each.name === method)?.options ?? [];

	const announceWarnings = (run: Run) => {
		const { judged } = post;
		if (judged !== undefined && judged.version === run.network?.version_id) {
			post.judged = undefined;
			const waited = new Promise((resolve) =>
				setTimeout(resolve, ANNOUNCED_WAIT_MS),
			);
			void Promise.all([
				judged.methods,
				Promise.race([judged.announced, waited]),
			]).then(([methods]) => {
				if (methods?.version_id !== judged.version) return;
				const warnings =
					methods.items.find((each) => each.name === run.method)?.warnings ??
					[];
				for (const warning of warnings)
					toast.add({ title: warning.detail, type: "warning" });
			});
		}
	};

	const started = async (run: Run) => {
		const latestKey = latestRunQueryOptions(project, name).queryKey;
		await queryClient.cancelQueries({ queryKey: latestKey });
		queryClient.setQueryData(latestKey, {
			items: [run],
			total: 1,
			limit: 1,
			offset: 0,
		});
		const recentKey = recentRunsQueryOptions(project, name).queryKey;
		await queryClient.cancelQueries({ queryKey: recentKey });
		const before = queryClient.getQueryData(recentKey);
		const earlierRuns =
			before &&
			before.total - (before.items.some((each) => each.id === run.id) ? 1 : 0);
		queryClient.setQueryData(recentKey, (was) => {
			const others = (was?.items ?? []).filter((each) => each.id !== run.id);
			return {
				items: [run, ...others].slice(0, RECENT_RUNS),
				total:
					was === undefined
						? 1
						: was.total + (others.length < was.items.length ? 0 : 1),
				limit: RECENT_RUNS,
				offset: 0,
			};
		});
		void queryClient.invalidateQueries({ queryKey: getListRunsQueryKey() });
		if (!isInFlight(run))
			void invalidatePath(queryClient, getListProjectsQueryKey()[0]);
		const reported = reportedRuns.get(queryClient) ?? new Set<string>();
		reportedRuns.set(queryClient, reported);
		if (framework !== undefined && !reported.has(run.id)) {
			reported.add(run.id);
			const runOptions =
				chosen?.method.name === run.method
					? chosen.method.options
					: optionsOf(run.method);
			const solver = solverOf(run, runOptions);
			track("run_started", {
				framework: framework.toLowerCase(),
				saved_first: post.savedFirst === true ? "yes" : "no",
				method: run.method.toLowerCase(),
				...(earlierRuns !== undefined && {
					first_run: earlierRuns === 0 ? "yes" : "no",
				}),
				...(solver && { solver }),
				...setUpOf(run, runOptions),
				...(components !== undefined && {
					network_size:
						components < 1000
							? "under_1k"
							: components < 10_000
								? "1k_10k"
								: "over_10k",
				}),
			});
			// The run subscriber sends nothing for a run first seen finished.
			if (!isInFlight(run) && claimRunEnd(queryClient, run.id))
				track("run_ended", runEndProperties(run));
		}
		announceWarnings(run);
		chosen?.onStarted?.();
		clearFixes(run.method);
		(saveFirst?.onSolved ?? onStarted)();
	};

	// A fix is chosen afresh for each run, so a solve that started clears it.
	const clearFixes = (method: string) => {
		const fixes = optionsOf(method).filter((option) => option.writes_inputs);
		for (const [option, value] of Object.entries(choiceFor(fixes)))
			form.setFieldValue(`params.${option}`, value);
	};

	const runIdsOn = async (version: string) => {
		try {
			const listed = await queryClient.fetchQuery(
				networkRunsQueryOptions(project, name),
			);
			return listed
				.filter((run) => run.network?.version_id === version)
				.map((run) => run.id);
		} catch {
			return undefined;
		}
	};

	// A run on `version` that was not there before the POST was first sent: the one
	// an unanswered POST may have started. Null when there is none, undefined when that
	// could not be told, as when the runs before it could not be read.
	const runOn = async (version: string, listed?: Run[]) => {
		const { known, sent } = post;
		if (sent === undefined) return null;
		if (known === undefined) return undefined;
		let runs: Run[];
		try {
			runs =
				listed ??
				(await queryClient.fetchQuery(networkRunsQueryOptions(project, name)));
		} catch {
			return undefined;
		}
		return lostIn(runs, version) ?? null;
	};
	// No method was sent when the methods could not be read: the server ran its default.
	const lostIn = (runs: readonly Run[], version: string) => {
		const { known, sent } = post;
		if (sent === undefined || known === undefined) return undefined;
		return runs.find(
			(run) =>
				run.network?.version_id === version &&
				(sent.method === "" || run.method === sent.method) &&
				sameParams(optionsOf(sent.method), run.solve_params, sent.params) &&
				!known.includes(run.id),
		);
	};
	// A live run a lost POST started is claimed as soon as the runs read anyway show
	// it: Solve, which would claim it, is disabled while a run is live. An ended one is
	// left for Solve to claim, but its fixes are cleared once, as they were chosen for it.
	const shownRuns = runs.data;
	const recentRuns = recent.data?.items;
	const fixesCleared = useRef<string>(undefined);
	useEffect(() => {
		if (post.unconfirmed !== true || post.posting === true) return;
		if (post.versionId === undefined) return;
		const seen = [
			...(last === undefined ? [] : [last]),
			...(recentRuns ?? []),
			...(shownRuns ?? []),
		];
		const lost = lostIn(seen, post.versionId);
		if (lost === undefined) return;
		if (!isInFlight(lost)) {
			if (fixesCleared.current !== lost.id) {
				fixesCleared.current = lost.id;
				announceWarnings(lost);
				chosen?.onStarted?.();
				clearFixes(lost.method);
			}
			return;
		}
		post.key = crypto.randomUUID();
		post.unconfirmed = false;
		setAlert(undefined);
		void started(lost);
	});
	// Decision 8: the run the form opened on, not whichever is latest now.
	const [seed] = useState(last);
	const choiceOf = (method: string) =>
		choiceFor(
			optionsOf(method),
			method === seed?.method
				? withoutFixes(optionsOf(method), seed.solve_params)
				: {},
		);
	const [defaults] = useState(() => {
		if (chosen !== undefined) return { method: chosen.method.name, params: {} };
		const method =
			offered.find((each) => each.name === last?.method)?.name ??
			offered[0]?.name ??
			"";
		return { method, params: choiceOf(method) };
	});

	const form = useForm({
		defaultValues: defaults,
		validators: {
			onChange: ({ value }) => {
				const options = optionsOf(value.method);
				const fields = Object.fromEntries(
					options.flatMap((option) => {
						const problem =
							blockingCondition(option, options, value.params) === undefined
								? problemOfChoice(option, value.params[option.name] ?? "", i18n)
								: undefined;
						return problem
							? [[`params.${option.name}`, { message: problem }]]
							: [];
					}),
				);
				return Object.keys(fields).length > 0 ? { fields } : undefined;
			},
		},
		onSubmitInvalid: ({ formApi }) => {
			const invalid = layOutOptions(
				optionsOf(formApi.state.values.method),
			).rest.find(
				(option) =>
					formApi.state.fieldMeta[`params.${option.name}`]?.isValid === false,
			);
			if (invalid !== undefined) {
				setGroup(invalid.group.slug);
				setAdvanced(true);
			}
		},
		onSubmit: async (submitted) => {
			if (!writesNetwork(project, name)) return;
			if (onPage?.draft !== undefined) {
				const picked = methods.find(
					(each) => each.name === submitted.value.method,
				);
				onPage.saveAndSolve(
					picked === undefined
						? undefined
						: {
								method: picked,
								request: requestOf(submitted.value),
								onStarted: () => clearFixes(picked.name),
							},
				);
				return;
			}
			// Marked from the first read, so the dialog cannot close before the POST.
			post.posting = true;
			try {
				await solve(submitted.value);
			} finally {
				post.posting = false;
			}
		},
	});

	function requestOf(value: Choice): RunCreate | undefined {
		const solve_params = solveParams(optionsOf(value.method), value.params);
		const method =
			value.method === (methods[0]?.name ?? "") ? undefined : value.method;
		return method === undefined && solve_params === undefined
			? undefined
			: { method, solve_params };
	}

	async function solve(value: Choice) {
		setAlert(undefined);
		setRefusals({});
		const options = optionsOf(value.method);
		const data = chosen === undefined ? requestOf(value) : chosen.request;
		const solve_params = data?.solve_params ?? undefined;
		let solving = versionId;
		let nothingSaved = true;
		let listed: Run[] | undefined;
		if (saveFirst !== undefined) {
			const result = await saveFirst.save();
			if (result === undefined) return;
			const saved = result.version;
			solving = saved;
			nothingSaved = !result.saved;
			// What the method can run on is judged again on the version just saved. A read
			// still answering for the version before the save would be taken up instead.
			const readMethods = () =>
				queryClient.fetchQuery({
					...getListNetworkMethodsQueryOptions(project, name),
					staleTime: 0,
				});
			let judged: NetworkMethodPage | undefined;
			try {
				await queryClient.cancelQueries({
					queryKey: getListNetworkMethodsQueryKey(project, name),
				});
				judged = await readMethods();
			} catch {}
			const verdict =
				judged?.version_id === saved
					? judged.items.find((each) => each.name === value.method)
					: undefined;
			if (verdict?.is_available === false) {
				setRefused({
					method: value.method,
					detail: verdict.detail,
					version: saved,
				});
				return;
			}
			post.judged = {
				version: saved,
				// A read that failed is tried once more, beside the solve, not before it.
				methods:
					judged?.version_id === saved
						? Promise.resolve(judged)
						: readMethods().catch(() => undefined),
				announced: result.announced ?? Promise.resolve(),
			};
		} else {
			try {
				listed = await queryClient.fetchQuery(
					networkRunsQueryOptions(project, name),
				);
			} catch {}
		}
		// The run a POST left unanswered may have started is claimed before anything
		// else, the repeat check included, since that run may have since succeeded.
		if (post.unconfirmed === true && post.versionId !== undefined) {
			const lost = await runOn(post.versionId, listed);
			if (lost) {
				post.key = crypto.randomUUID();
				post.unconfirmed = false;
				await started(lost);
				return;
			}
			// Only the same version may be sent again under the same key. Otherwise it is
			// reported once, and the next Solve goes ahead.
			if (lost === undefined && post.versionId !== solving) {
				post.unconfirmed = false;
				setAlert(
					nothingSaved
						? t`Whether the solve started could not be confirmed.`
						: t`The version was saved, but whether the solve started could not be confirmed.`,
				);
				return;
			}
			// No run started, and the solve moves to a newer version: the repeat check
			// applies again. The same version keeps its key for the server to replay.
			if (lost === null && post.versionId !== solving) post.unconfirmed = false;
		}
		const picked = methods.find((each) => each.name === value.method);
		if (
			saveFirst === undefined &&
			post.unconfirmed !== true &&
			listed !== undefined &&
			picked !== undefined &&
			repeatedRun(
				methods,
				listed,
				{ version_id: versionId, results_run_id: resultsRunId },
				picked,
				solve_params,
			) !== undefined
		) {
			return;
		}
		if (post.versionId !== solving) {
			post.key = crypto.randomUUID();
			post.versionId = solving;
			post.unconfirmed = false;
		}
		if (post.unconfirmed !== true) {
			post.known =
				saveFirst === undefined
					? listed
							?.filter((run) => run.network?.version_id === solving)
							.map((run) => run.id)
					: await runIdsOn(solving);
			post.sent = { method: value.method, params: solve_params };
			post.savedFirst = !nothingSaved;
		}
		try {
			// The reads above can outlast this tab's lock, or its stay on the network.
			const run = await holdHandover(
				project,
				name,
				async () =>
					writesNetwork(project, name)
						? createRun(project, name, data, {
								headers: {
									"Idempotency-Key": post.key,
									"If-Match": `"${solving}"`,
								},
							})
						: undefined,
				false,
			);
			if (run === undefined) {
				const why = writeRefusal(project, name);
				setAlert(
					nothingSaved
						? why
						: t`The version was saved, but the solve was not started. ${why}`,
				);
				return;
			}
			post.key = crypto.randomUUID();
			post.unconfirmed = false;
			await started(run);
		} catch (error) {
			for (const { queryKey } of [
				latestRunQueryOptions(project, name),
				recentRunsQueryOptions(project, name),
			])
				void queryClient.invalidateQueries({ queryKey });
			const problem = problemOf(error);
			const unconfirmed = post.unconfirmed === true;
			const stale = problem?.type === "/problems/precondition-failed";
			if (problem?.status !== undefined && problem.status < 500) {
				// The server checks If-Match before it replays a key, so a stale refusal of
				// a retry says nothing of whether the first POST started a run.
				if (!(stale && unconfirmed)) {
					post.key = crypto.randomUUID();
					post.unconfirmed = false;
				}
			} else {
				post.unconfirmed = true;
				// The dialog may close before the run it may have started is read.
				chosen?.onStarted?.();
			}
			if (stale) {
				if (saveFirst !== undefined) {
					setOvertaken(true);
					if (unconfirmed) {
						const run = await runOn(solving);
						if (run) {
							await started(run);
							return;
						}
						post.key = crypto.randomUUID();
						post.unconfirmed = false;
						if (run === undefined) {
							setAlert(
								nothingSaved
									? t`Whether the solve started could not be confirmed.`
									: t`The version was saved, but whether the solve started could not be confirmed.`,
							);
							return;
						}
					}
					setAlert(
						nothingSaved
							? t`${name} now has a newer version, so nothing was solved.`
							: t`The version was saved, but ${name} now has a newer version, so nothing was solved.`,
					);
					return;
				}
				let confirmed = true;
				if (unconfirmed) {
					const run = await runOn(solving);
					post.key = crypto.randomUUID();
					post.unconfirmed = false;
					if (run) {
						await started(run);
						return;
					}
					confirmed = run === null;
				}
				try {
					const fresh = await queryClient.fetchQuery({
						...getGetNetworkQueryOptions(project, name),
						staleTime: 0,
					});
					onMoved(fresh.version_id ?? undefined);
					if (!confirmed) {
						setAlert(t`Whether the solve started could not be confirmed.`);
						return;
					}
					setRefused(undefined);
					void queryClient.invalidateQueries({
						queryKey: getListNetworkMethodsQueryKey(project, name),
					});
					if (onPage === undefined) {
						setAlert(
							t`${name} changed since you opened this, so nothing was solved.`,
						);
						return;
					}
					const now = await queryClient
						.fetchQuery(
							getGetNetworkVersionQueryOptions(
								project,
								name,
								fresh.version_id ?? "",
							),
						)
						.then(
							(read) => read.version_number,
							() => undefined,
						);
					setAlert(
						now === undefined
							? t`${name} gained a version just now, so nothing was solved.`
							: t`${name} gained a version just now, so nothing was solved. Solve again to solve v${i18n.number(now)}.`,
					);
				} catch (reading) {
					setAlert(
						confirmed
							? (problemOf(reading)?.detail ??
									t`${name} changed since you opened this, and could not be read again.`)
							: t`Whether the solve started could not be confirmed.`,
					);
				}
				return;
			}
			if (problem?.type === "/problems/method-not-applicable") {
				void queryClient.invalidateQueries({
					queryKey: getListNetworkMethodsQueryKey(project, name),
				});
				setRefused({
					method: value.method,
					version: solving,
					detail: problem.detail ?? problem.title ?? "",
				});
				return;
			}
			const refusal = solveRefusal(error, options);
			if (refusal !== undefined) {
				setRefusals(refusal.fields);
				const refused = layOutOptions(options).rest.find(
					(option) => refusal.fields[option.name] !== undefined,
				);
				if (refused !== undefined) {
					setGroup(refused.group.slug);
					setAdvanced(true);
				}
				setAlert(refusal.form);
				return;
			}
			setAlert(problem?.detail ?? t`Could not start the solve. Try again.`);
		}
	}

	const values = useStore(form.store, (state) => state.values);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
	const locked = submitting || saveFirst?.busy === true || !writes;
	const onSubmittingChange = saveFirst?.onSubmittingChange;
	useEffect(() => {
		onSubmittingChange?.(submitting);
	}, [submitting, onSubmittingChange]);
	const options = optionsOf(values.method);
	const method = methods.find((each) => each.name === values.method);
	const layout = layOutOptions(options);
	const isBlocked = (option: SolveOption) =>
		blockingCondition(option, options, values.params) !== undefined;
	const refusalOf = (option: SolveOption) =>
		isBlocked(option) ? undefined : refusals[option.name];
	const advancedInvalid = useStore(form.store, (state) =>
		layout.rest.some(
			(option) =>
				refusalOf(option) !== undefined ||
				state.fieldMeta[`params.${option.name}`]?.isValid === false,
		),
	);
	const judgedVersion =
		availability.data?.version_id === versionId ? availability.data : undefined;
	const judged = judgedVersion?.items.find(
		(each) => each.name === values.method,
	);
	// Save and solve's refusal is for the version it saved, not the one it opened on.
	const refusalStands =
		refused?.method === values.method &&
		(saveFirst !== undefined || refused.version === versionId);
	// A draft's Save and solve solves the version it saves, not the current one, so
	// nothing judged of the current version holds it back.
	const draft = onPage?.draft;
	const drafting = draft !== undefined;
	const unavailable = drafting
		? undefined
		: refused !== undefined && refusalStands
			? refused.detail
			: saveFirst === undefined && judged?.is_available === false
				? judged.detail
				: undefined;
	// Without the solve options a run takes the server's default method, listed first.
	const warned = methods.length === 0 ? judgedVersion?.items[0] : judged;
	const warnings =
		drafting || saveFirst !== undefined ? [] : (warned?.warnings ?? []);
	const repeated =
		saveFirst !== undefined ||
		drafting ||
		method === undefined ||
		runs.data === undefined
			? undefined
			: repeatedRun(
					methods,
					runs.data,
					{ version_id: versionId, results_run_id: resultsRunId },
					method,
					solveParams(options, values.params),
				);
	const live =
		!drafting &&
		(isInFlight(last) || recent.data?.items.some(isInFlight) === true);
	// A POST left unanswered: Solve claims its run, which may be the repeat's.
	const recovering = post.unconfirmed === true;
	const cannotSolve =
		!writes ||
		overtaken ||
		draft?.stale === true ||
		draft?.unsavable === true ||
		saveFirst?.disabled === true ||
		versionId === "" ||
		((unavailable !== undefined || repeated !== undefined) && !recovering) ||
		(!drafting && runs.isPending) ||
		(onPage !== undefined && !drafting && recent.isPending);
	const solvedVersion = repeated?.network?.version_id ?? "";
	const solved = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, solvedVersion),
		enabled: solvedVersion !== "",
	});
	const solvedNumber = solved.data?.version_number;
	// Settled, so the wording without a number is only for a failed read.
	const shownRepeat =
		repeated !== undefined &&
		!recovering &&
		(solvedVersion === "" || solved.isSuccess || solved.isError)
			? repeated
			: undefined;
	const repeatedBy = shownRepeat === undefined ? undefined : `${uid}-repeated`;
	const repeatLine = shownRepeat !== undefined && (
		<p
			id={`${uid}-repeated`}
			role="status"
			className={
				onPage === undefined
					? "text-muted-foreground text-sm sm:me-auto sm:self-center"
					: "text-muted-foreground text-sm"
			}
		>
			{solvedNumber === undefined
				? t`Run ${shortId(shownRepeat.id)} already solved this network's inputs with these options.`
				: t`Run ${shortId(shownRepeat.id)} already solved v${i18n.number(solvedNumber)} with these options.`}
		</p>
	);
	const params = solveParams(options, values.params);
	const advancedSet = Object.keys(params ?? {}).filter((name) =>
		layout.rest.some((option) => option.name === name),
	).length;
	const next =
		versionNumber === undefined ? undefined : i18n.number(versionNumber + 1);
	const count = draft?.count ?? 0;
	const draftLine =
		draft === undefined ? undefined : draft.stale ? (
			<p id={`${uid}-draft`} className="text-destructive text-sm">
				{t`Move your changes to the latest version, or discard them, before you solve.`}
			</p>
		) : (
			<p id={`${uid}-draft`} className="text-muted-foreground text-sm">
				{next === undefined
					? plural(count, {
							one: "Your # change is saved as a new version first, then that version is solved.",
							other:
								"Your # changes are saved as a new version first, then that version is solved.",
						})
					: plural(count, {
							one: `Your # change is saved as v${next} first, then v${next} is solved.`,
							other: `Your # changes are saved as v${next} first, then v${next} is solved.`,
						})}
			</p>
		);
	const refusedLines =
		chosen === undefined
			? []
			: [
					...(unavailable === undefined ? [] : [unavailable]),
					...Object.entries(refusals).map(
						([option, message]) => `${option}: ${message}`,
					),
				];

	const warningLines = warnings.length > 0 && (
		<div
			id={`${uid}-method-warnings`}
			className="flex flex-col gap-1 rounded-md bg-warning/10 px-3 py-2 text-sm text-warning-text"
		>
			{warnings.map((warning) => (
				<p key={warning.type} className="flex items-start gap-2">
					<TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
					{warning.detail}
				</p>
			))}
		</div>
	);

	const groups = optionGroups(layout.rest);
	const shownGroup =
		groups.find((each) => each.slug === group)?.slug ?? groups[0]?.slug;
	const switched = layout.advanced && groups.length > 1;
	const blockedReason = (option: SolveOption) => {
		const blocked = blockingCondition(option, options, values.params);
		if (blocked === undefined) return undefined;
		const blocking = options.find((each) => each.name === blocked.option);
		const name = blocking?.label ?? blocked.option;
		const [first, second, ...others] = blocked.values.map((each) =>
			typeof each === "boolean"
				? each
					? t`on`
					: t`off`
				: valueLabelOf(blocking, String(each)),
		);
		if (second === undefined) return t`Applies only when ${name} is ${first}.`;
		if (others.length === 0)
			return t`Applies only when ${name} is ${first} or ${second}.`;
		const allowed = [first, second, ...others].join(", ");
		return t`Applies only when ${name} is one of ${allowed}.`;
	};
	const optionField = (
		option: SolveOption,
		shown: "top" | "tick" | "rest" = "rest",
	) => (
		<form.Field key={option.name} name={`params.${option.name}`}>
			{(field) => {
				const refusal = refusalOf(option);
				return (
					<SolveOptionField
						id={`${uid}-${field.name}`}
						option={option}
						value={field.state.value}
						errors={
							refusal === undefined
								? field.state.meta.errors
								: [{ message: refusal }]
						}
						blocked={blockedReason(option)}
						disabled={isBlocked(option) || locked}
						top={shown === "top"}
						tick={shown === "tick"}
						onValueChange={(next) => {
							post.key = crypto.randomUUID();
							post.unconfirmed = false;
							setRefusals(({ [option.name]: _, ...others }) => others);
							field.handleChange(next);
						}}
						onBlur={field.handleBlur}
					/>
				);
			}}
		</form.Field>
	);
	const rest = (
		<FieldGroup className="gap-3">
			{layout.rest.map((option) => (
				// Hidden, not unmounted, so a field in another group keeps its error.
				<div
					key={option.name}
					hidden={switched && option.group.slug !== shownGroup}
				>
					{optionField(option)}
				</div>
			))}
		</FieldGroup>
	);
	return (
		<form
			noValidate
			className="contents"
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
		>
			<div className="flex flex-col gap-5 pt-2">
				{saveFirst?.fields}
				{alert !== undefined && (
					<p
						role="alert"
						className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
					>
						{alert}
					</p>
				)}
				{saveFirst !== undefined && (
					<span id={`${uid}-options`} className="-mb-2 font-medium text-sm">
						{t`Solve options`}
					</span>
				)}
				{chosen !== undefined ? (
					<div className="flex flex-col gap-2">
						<SolveOptionsSummary
							method={chosen.method}
							params={chosen.request?.solve_params ?? undefined}
							labelledBy={`${uid}-options`}
						/>
						{refusedLines.map((line) => (
							<FieldError key={line}>{line}</FieldError>
						))}
					</div>
				) : methods.length === 0 ? (
					<>
						<p className="text-muted-foreground">
							{t`Could not read the solve options. Solve with the defaults.`}
						</p>
						{warningLines}
					</>
				) : (
					<FieldGroup className="gap-4">
						<div className="flex flex-col gap-2">
							<PanelRow
								id={`${uid}-method`}
								label={t`Method`}
								error={unavailable}
								disabled={locked}
							>
								<div className="relative">
									<ItemsSelect
										id={`${uid}-method`}
										className={cn(
											BOXED,
											"w-full px-3 data-[size=default]:h-11.5",
											// The ⓘ's 24px target and its gap, beside which the name truncates.
											hasFieldHelp({ description: method?.description }) &&
												"*:data-[slot=select-value]:pe-7",
										)}
										value={values.method}
										disabled={locked}
										items={offered.map((each) => ({
											value: each.name,
											label: each.label,
										}))}
										aria-invalid={unavailable !== undefined}
										aria-describedby={
											[
												unavailable === undefined
													? undefined
													: `${uid}-method-error`,
												warnings.length > 0
													? `${uid}-method-warnings`
													: undefined,
											]
												.filter((id) => id !== undefined)
												.join(" ") || undefined
										}
										onChange={(next) => {
											post.key = crypto.randomUUID();
											post.unconfirmed = false;
											setRefused(undefined);
											setRefusals({});
											form.reset(
												{ method: next, params: choiceOf(next) },
												{ keepDefaultValues: true },
											);
										}}
									/>
									{method !== undefined && (
										// Beside the trigger, not in it: a button cannot hold another. The
										// hidden copy of the name puts the ⓘ just after it.
										// end-8: the trigger's end padding, gap and chevron.
										<span className="pointer-events-none absolute inset-y-0 start-0 end-8 flex items-center gap-1 border border-transparent ps-3 text-md">
											<span className="invisible truncate">{method.label}</span>
											<span className="pointer-events-auto flex">
												<FieldHelp
													label={method.label}
													attribute={method.name}
													description={method.description}
												/>
											</span>
										</span>
									)}
								</div>
							</PanelRow>
							{warningLines}
						</div>
						{layout.top.map((option) => optionField(option, "top"))}
					</FieldGroup>
				)}
				{chosen === undefined && layout.after[0] !== undefined && (
					<fieldset
						aria-labelledby={`${uid}-after`}
						className="flex flex-col gap-1 rounded-lg border border-input px-3 pt-2.5 pb-1.5"
					>
						<span id={`${uid}-after`} className="text-muted-foreground text-xs">
							{layout.after[0].group.label}
						</span>
						{layout.after.map((option) => (
							<div key={option.name} className="py-1.5">
								{optionField(option, "tick")}
							</div>
						))}
					</fieldset>
				)}
				{chosen !== undefined ||
				layout.rest.length === 0 ? null : layout.advanced ? (
					<SolveAdvanced
						open={advanced || advancedInvalid}
						chosen={advancedSet}
						groups={switched ? groups : []}
						group={shownGroup}
						onOpenChange={setAdvanced}
						onGroupChange={setGroup}
					>
						{rest}
					</SolveAdvanced>
				) : (
					<div className="rounded-xl bg-background px-3 py-4">{rest}</div>
				)}
			</div>
			{onPage === undefined ? (
				<DialogFooter>
					{repeatLine}
					<form.Subscribe selector={(state) => state.isSubmitting}>
						{(submitting) => (
							<>
								<Button
									type="button"
									variant="outline"
									size="lg"
									disabled={submitting || saveFirst?.busy === true}
									onClick={onDone}
								>
									{saveFirst === undefined ? t`Cancel` : t`Keep editing`}
								</Button>
								{saveFirst !== undefined && (
									<Button
										type="button"
										variant="outline"
										size="lg"
										disabled={submitting || saveFirst.disabled || overtaken}
										onClick={saveFirst.onSaveOnly}
									>
										{t`Save only`}
									</Button>
								)}
								<Button
									type="submit"
									size="lg"
									disabled={submitting || cannotSolve}
									aria-describedby={repeatedBy}
								>
									{saveFirst === undefined ? (
										<PlayIcon className="fill-current" />
									) : (
										<CustomSavePlay />
									)}
									{saveFirst === undefined ? t`Solve` : t`Save and solve`}
								</Button>
							</>
						)}
					</form.Subscribe>
				</DialogFooter>
			) : (
				<div className="flex flex-col gap-2 pt-5">
					{draftLine}
					<Button
						type="submit"
						size="lg"
						variant={draft?.stale === true ? "outline" : "default"}
						className="w-full"
						disabled={submitting || live || cannotSolve}
						aria-describedby={drafting ? `${uid}-draft` : repeatedBy}
					>
						{drafting ? (
							<CustomSavePlay />
						) : live ? (
							<Loader2Icon className="animate-spin" />
						) : (
							<PlayIcon className="fill-current" />
						)}
						{drafting ? t`Save and solve` : live ? t`Solving…` : t`Solve`}
					</Button>
					{repeatLine}
				</div>
			)}
		</form>
	);
}
