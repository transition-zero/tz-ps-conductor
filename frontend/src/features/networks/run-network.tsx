import { useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getListFrameworkComponentTypesQueryOptions,
	getListFrameworkMethodsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	createRun,
	getListNetworkMethodsQueryKey,
	getListNetworkMethodsQueryOptions,
	useCreateRun,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { restsOn } from "#/features/components/draft/record";
import { useDraftRecord } from "#/features/components/draft/store";
import {
	type DraftDialog,
	DraftDialogs,
} from "#/features/components/draft-dialogs";
import { typeMaps } from "#/features/components/type-label";
import { useAppForm } from "#/features/forms/app-form";
import {
	type ProblemMapping,
	problemSlug,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
import { useRefusal } from "#/features/forms/refusal";
import { track } from "#/features/product-tips/track";
import {
	networkRunsQueryOptions,
	repeatedRun,
} from "#/features/runs/repeated-run";
import { isInFlight } from "#/features/runs/run-format";
import {
	methodRefusal,
	RunMethodField,
} from "#/features/runs/run-method-field";
import {
	choiceProblems,
	isMainOption,
	optionLabel,
	type SolveChoice,
	solveParams,
	solveRefusal,
} from "#/features/runs/solve-options";
import { SolveOptionsFields } from "#/features/runs/solve-options-fields";
import { ifMatch } from "#/features/series/series-write";
import { findVersion, versionLabel } from "#/features/versions/version-label";
import { shortId } from "#/lib/short-id";
import { Alert } from "#/ui/components/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { Button } from "#/ui/components/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import { latestRunQueryOptions } from "./latest-run";
import { RunTrigger } from "./run-trigger";

// The refusal of the run's method, beside the refusals of its options.
const METHOD = "method";

// A network's name can be one unbroken word wider than the dialog. `after` stays
// beside it, so a full stop never wraps onto a line of its own. A clipped name is a
// Tab stop, so the keyboard can reach the tooltip that shows it whole.
function ClippedName({ name, after }: { name: string; after?: string }) {
	const ref = useRef<HTMLSpanElement>(null);
	const [clipped, setClipped] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new name needs measuring again
	useLayoutEffect(() => {
		const element = ref.current;
		if (element === null) {
			return;
		}
		const measure = () => setClipped(element.scrollWidth > element.clientWidth);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [name]);
	return (
		<span className="inline-flex min-w-0 max-w-full align-bottom">
			<Tooltip disabled={!clipped}>
				<TooltipTrigger
					render={<span ref={ref} tabIndex={clipped ? 0 : undefined} />}
					className="truncate rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
				>
					{name}
				</TooltipTrigger>
				<TooltipContent>{name}</TooltipContent>
			</Tooltip>
			{after}
		</span>
	);
}

export function RunNetworkButton({
	project,
	network,
	latest,
	onStarted,
	compact = false,
}: {
	project: string;
	network: Network;
	latest: Run | undefined;
	onStarted: (run: Run) => void;
	// A play icon alone, for a row in the tree.
	compact?: boolean;
}) {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const draft = useDraftRecord(project, network.name);
	const [open, setOpen] = useState<"confirm" | DraftDialog>();
	// One post per confirmation: a second click can land before the dialog closes,
	// even after the first post has returned. The key outlives a post that got no
	// answer (a timeout or a 5xx), so a retry reuses it and the server de-duplicates
	// a run it may have queued. A retry with a different choice gets a new key, since the
	// server answers 409 to a reused key with a different body.
	const idempotencyKey = useRef<string>(undefined);
	const keyedBody = useRef<string>(undefined);
	const posted = useRef(false);
	// The version the run must solve: the one the confirmation names, or the one Save
	// and run saved. The ref is what a post sends, since a post can follow a pin
	// before React renders again.
	const pinnedVersion = useRef<string>(undefined);
	const [pinned, setPinned] = useState<string>();
	const pin = (version: string | undefined) => {
		pinnedVersion.current = version;
		setPinned(version);
	};
	const [changed, setChanged] = useState<"opened" | "saved">();
	const changedAfterSave = useRef(false);
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(network.framework),
		enabled: draft !== undefined,
	});
	const versions = useQuery(
		getListNetworkVersionsQueryOptions(project, network.name),
	);
	const capabilities = useQuery(capabilitiesQueryOptions());
	const isHistoryKept = keepsHistory(capabilities.data);
	const methods = useQuery({
		...getListFrameworkMethodsQueryOptions(network.framework, {
			descriptions: true,
		}),
		enabled: open !== undefined,
	});
	const availability = useQuery({
		...getListNetworkMethodsQueryOptions(project, network.name),
		enabled: open === "confirm",
		staleTime: 0,
	});
	const [methodName, setMethodName] = useState<string>();
	const declared = methods.data?.items;
	const method =
		declared?.find((each) => each.name === methodName) ?? declared?.[0];
	const options = method?.options;
	const form = useAppForm({ defaultValues: { solve: {} as SolveChoice } });
	const { refusal, reset, show, clear } = useRefusal<string>();
	const runs = useQuery({
		...networkRunsQueryOptions(project, network.name),
		enabled: open === "confirm",
	});
	const choice = useStore(form.store, (state) => state.values.solve);
	const [found, setFound] = useState<Run>();
	const cachedRepeat =
		declared === undefined ||
		method === undefined ||
		runs.data === undefined ||
		changed !== undefined
			? undefined
			: repeatedRun(
					declared,
					runs.data,
					network,
					method,
					solveParams(method.options, choice),
				);
	const repeated = found ?? cachedRepeat;
	const judged =
		availability.data?.version_id === (pinned ?? network.version_id)
			? availability.data?.items
			: undefined;
	const methodRefused = refusal.fields[METHOD] ?? methodRefusal(method, judged);
	const [advanced, setAdvanced] = useState(false);
	useEffect(() => {
		if (draft === undefined) {
			setOpen((dialog) => (dialog === "confirm" ? dialog : undefined));
		}
	}, [draft]);
	const create = useCreateRun({
		mutation: {
			mutationFn: ({ project, name, data }) =>
				createRun(project, name, data, {
					headers: {
						"Idempotency-Key": idempotencyKey.current ?? "",
						...ifMatch(pinnedVersion.current),
					},
				}),
		},
	});

	const showRefusal = (mapping: ProblemMapping<string>) => {
		show(mapping);
		const advancedField = options?.some(
			(option) =>
				!isMainOption(option, options) &&
				mapping.fields[option.name] !== undefined,
		);
		if (advancedField) {
			setAdvanced(true);
		}
	};

	const checkChoice = () => {
		const problems = choiceProblems(options ?? [], form.state.values.solve);
		if (Object.keys(problems).length === 0) {
			return true;
		}
		showRefusal({ fields: problems });
		return false;
	};

	// Resolves to whether the dialog may close: a refused solve option keeps it open
	// for the person to fix, unless the refusal cannot be shown there.
	const start = async ({
		keepOpen,
		version,
	}: {
		keepOpen: boolean;
		version?: string;
	}) => {
		if (posted.current) {
			return true;
		}
		posted.current = true;
		if (version !== undefined) {
			pin(version);
		}
		const solve_params =
			options === undefined
				? undefined
				: solveParams(options, form.state.values.solve);
		const chosenMethod =
			method === undefined || method === declared?.[0]
				? undefined
				: method.name;
		const data =
			chosenMethod === undefined && solve_params === undefined
				? undefined
				: { method: chosenMethod, solve_params };
		const body = JSON.stringify(data ?? null);
		if (keyedBody.current !== undefined && keyedBody.current !== body) {
			idempotencyKey.current = crypto.randomUUID();
		}
		keyedBody.current = body;
		try {
			const run = await create.mutateAsync({
				project,
				name: network.name,
				data,
			});
			idempotencyKey.current = undefined;
			keyedBody.current = undefined;
			track("run_started", { framework: network.framework.toLowerCase() });
			onStarted(run);
			return true;
		} catch (error) {
			const problem = readProblem(error);
			if (problem !== undefined && problem.status < 500) {
				idempotencyKey.current = undefined;
				keyedBody.current = undefined;
			}
			void queryClient.invalidateQueries({
				queryKey: latestRunQueryOptions(project, network.name).queryKey,
			});
			if (
				problem !== undefined &&
				problemSlug(problem) === "precondition-failed"
			) {
				void queryClient.invalidateQueries({
					queryKey: getGetNetworkQueryKey(project, network.name),
				});
				void queryClient.invalidateQueries({
					queryKey: getListNetworkVersionsQueryKey(project, network.name),
				});
				posted.current = false;
				if (keepOpen) {
					setChanged("opened");
					return false;
				}
				changedAfterSave.current = true;
				return true;
			}
			if (
				keepOpen &&
				problem !== undefined &&
				problemSlug(problem) === "method-not-applicable"
			) {
				void queryClient.invalidateQueries({
					queryKey: getListNetworkMethodsQueryKey(project, network.name),
				});
				idempotencyKey.current ??= crypto.randomUUID();
				posted.current = false;
				show({ fields: { [METHOD]: problem.detail ?? problem.title } });
				return false;
			}
			const refused =
				options === undefined ? undefined : solveRefusal(error, options);
			if (refused === undefined) {
				toastProblem(error, "Could not start the run.");
				return true;
			}
			if (keepOpen) {
				idempotencyKey.current ??= crypto.randomUUID();
				posted.current = false;
				showRefusal(refused);
				return false;
			}
			toast.error(
				[
					refused.form,
					...Object.entries(refused.fields).map(
						([name, message]) =>
							`${optionLabel(options ?? [], name)}: ${message}`,
					),
				]
					.filter((line) => line !== undefined)
					.join("; "),
			);
			return true;
		}
	};

	// True when the network's runs, read fresh, hold one that already solved `target`
	// with the chosen options. A failed read lets the run go: the check is advice only.
	const refusesRepeat = async (target: Network) => {
		if (declared === undefined || method === undefined) {
			return false;
		}
		try {
			const fresh = await queryClient.fetchQuery(
				networkRunsQueryOptions(project, network.name),
			);
			const again = repeatedRun(
				declared,
				fresh,
				target,
				method,
				solveParams(method.options, form.state.values.solve),
			);
			setFound(again);
			return again !== undefined;
		} catch {
			return false;
		}
	};

	const openWith = (dialog: "confirm" | DraftDialog) => {
		idempotencyKey.current ??= crypto.randomUUID();
		posted.current = false;
		pin(network.version_id ?? undefined);
		setChanged(undefined);
		setFound(undefined);
		setMethodName(undefined);
		form.reset();
		reset();
		setAdvanced(false);
		setOpen(dialog);
	};

	const runCurrentVersion = async () => {
		let current: Network;
		try {
			current = await queryClient.fetchQuery({
				...getGetNetworkQueryOptions(project, network.name),
				staleTime: 0,
			});
		} catch (error) {
			toastProblem(error, "Could not read the network.");
			return false;
		}
		if (await refusesRepeat(current)) {
			return false;
		}
		idempotencyKey.current ??= crypto.randomUUID();
		pin(current.version_id ?? undefined);
		setChanged(undefined);
		return start({ keepOpen: true });
	};

	const fieldsJudgedOn = (judgedRefusal: string | undefined) => (
		<>
			{declared !== undefined && method !== undefined && (
				<RunMethodField
					methods={declared}
					method={method}
					refusal={judgedRefusal}
					disabled={create.isPending}
					onChange={(name) => {
						clear(METHOD);
						setFound(undefined);
						setMethodName(name);
					}}
				/>
			)}
			<SolveOptionsFields
				form={form}
				fields="solve"
				options={options}
				failed={methods.isError}
				refusals={refusal.fields}
				advanced={advanced}
				disabled={create.isPending}
				onAdvancedChange={setAdvanced}
				onEdit={(name) => {
					clear(name);
					setFound(undefined);
				}}
			/>
		</>
	);

	const next =
		draft === undefined
			? "confirm"
			: network.version_id != null && restsOn(draft, network.version_id)
				? "save"
				: "rebase";
	const current = isHistoryKept
		? findVersion(versions.data?.items, pinned ?? network.version_id)
		: undefined;
	const maps = typeMaps(types.data?.items ?? []);

	return (
		<>
			<RunTrigger
				network={network}
				inFlight={isInFlight(latest) ? latest : undefined}
				next={next}
				typesLoaded={types.data !== undefined}
				compact={compact}
				onClick={() => openWith(next)}
			/>
			{draft !== undefined && types.data !== undefined && (
				<DraftDialogs
					project={project}
					network={network.name}
					framework={network.framework}
					draft={draft}
					types={maps}
					open={open === "confirm" ? undefined : open}
					onOpenChange={(next) => {
						if (next === undefined && changedAfterSave.current) {
							changedAfterSave.current = false;
							idempotencyKey.current ??= crypto.randomUUID();
							setChanged("saved");
							setOpen("confirm");
							return;
						}
						setOpen(next);
					}}
					onRefused={() => {}}
					onGoTo={(refusal) =>
						void navigate({
							to: "/projects/$project/networks/$name/components/$type",
							params: {
								project,
								name: network.name,
								type: refusal.entry.type,
							},
						})
					}
					run={async (version) => {
						await start({ keepOpen: false, version });
					}}
					runOptions={{
						fields: fieldsJudgedOn(refusal.fields[METHOD]),
						check: checkChoice,
					}}
				/>
			)}
			<AlertDialog
				open={open === "confirm"}
				onOpenChange={(next) => {
					if (!next && !create.isPending) {
						setOpen(undefined);
					}
				}}
			>
				<AlertDialogContent className="data-[size=default]:sm:max-w-lg">
					<form
						noValidate
						className="contents"
						onSubmit={async (event) => {
							event.preventDefault();
							if (
								repeated !== undefined ||
								methodRefused !== undefined ||
								!checkChoice()
							) {
								return;
							}
							if (changed === undefined && (await refusesRepeat(network))) {
								return;
							}
							const started =
								changed === undefined
									? await start({ keepOpen: true })
									: await runCurrentVersion();
							if (started) {
								setOpen(undefined);
							}
						}}
					>
						<AlertDialogHeader className="min-w-0">
							{/* The name's flex items are blocks, so without the label the dialog's
							    computed name reads "Run name ?". */}
							<AlertDialogTitle
								aria-label={`Run ${network.name}?`}
								className="flex w-full min-w-0 gap-1 sm:group-data-[size=default]/alert-dialog-content:justify-start justify-center"
							>
								Run <ClippedName name={network.name} after="?" />
							</AlertDialogTitle>
							<AlertDialogDescription className="w-full min-w-0 wrap-anywhere">
								{current === undefined
									? "This runs the current version of "
									: `This runs ${versionLabel(current, isHistoryKept)}, the current version of `}
								<ClippedName name={network.name} after="." />
							</AlertDialogDescription>
						</AlertDialogHeader>
						{changed !== undefined && (
							<Alert className="min-w-0">
								<p className="min-w-0">
									<ClippedName name={network.name} />
									{changed === "opened"
										? " changed since this dialog was opened, so nothing was run."
										: " changed after your save, so nothing was run."}
								</p>
							</Alert>
						)}
						{refusal.form !== undefined && (
							<Alert variant="destructive">
								<p>{refusal.form}</p>
							</Alert>
						)}
						{fieldsJudgedOn(methodRefused)}
						<AlertDialogFooter>
							{repeated !== undefined && (
								<p
									id="repeated-run"
									role="status"
									className="text-muted-foreground text-sm sm:mr-auto sm:self-center"
								>
									Run {shortId(repeated.id)} already solved this version with
									these options.
								</p>
							)}
							<AlertDialogCancel disabled={create.isPending}>
								Cancel
							</AlertDialogCancel>
							<Button
								type="submit"
								disabled={
									create.isPending ||
									repeated !== undefined ||
									methodRefused !== undefined ||
									runs.isPending
								}
								aria-describedby={
									repeated === undefined ? undefined : "repeated-run"
								}
							>
								{changed === undefined ? "Run" : "Run the current version"}
							</Button>
						</AlertDialogFooter>
					</form>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
