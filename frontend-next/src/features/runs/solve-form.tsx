import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
	Network,
	Run,
	RunMethod,
	SolveOption,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListFrameworkMethodsQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	createRun,
	getListNetworkMethodsQueryKey,
	getListNetworkMethodsQueryOptions,
	getListRunsQueryKey,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type ReactNode, useEffect, useState } from "react";
import { FieldHelp } from "@/features/forms/field-help";
import { FloatingField } from "@/features/forms/floating-field";
import { ItemsSelect } from "@/features/runs/items-select";
import { SolveAdvanced } from "@/features/runs/solve-advanced";
import { SolveOptionField } from "@/features/runs/solve-option-field";
import { useOptionValueLabel } from "@/features/runs/use-option-value-label";
import {
	blockingCondition,
	choiceFor,
	isInFlight,
	latestRunQueryOptions,
	layOutOptions,
	networkRunsQueryOptions,
	problemOfChoice,
	repeatedRun,
	shortId,
	solveParams,
	solveRefusal,
} from "@/features/runs/utils";
import { problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { FieldError, FieldGroup } from "@/ui/field";
import { CustomSavePlay, PlayIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

export interface Post {
	key: string;
	versionId?: string;
	posting?: boolean;
	// A POST with `key` ended without an answer, so it may have started a run.
	unconfirmed?: boolean;
	// The ids of the runs on `versionId` before `key` was first sent; undefined when
	// they could not be read.
	known?: string[];
}

// Saves the draft before the solve, which then solves the version it saved.
export interface SaveFirst {
	heading: string;
	fields: ReactNode;
	disabled: boolean;
	busy: boolean;
	// Resolves to the version to solve (the base when the save changed nothing; `saved`
	// is whether a version was written), or undefined when the save did not land.
	save: () => Promise<{ version: string; saved: boolean } | undefined>;
	onSaveOnly: () => void;
	// Whether the save or the solve after it is being sent.
	onSubmittingChange: (submitting: boolean) => void;
	onSolved: () => void;
}

export function SolveForm({
	project,
	name,
	post,
	onDone,
	saveFirst,
}: {
	project: string;
	name: string;
	post: Post;
	onDone: () => void;
	saveFirst?: SaveFirst;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const [pinned, setPinned] = useState(
		() =>
			queryClient.getQueryData<Network>(getGetNetworkQueryKey(project, name))
				?.version_id ?? undefined,
	);
	const versionId = pinned ?? network.data?.version_id ?? "";
	const version = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, versionId),
		enabled: versionId !== "",
	});
	const methods = useQuery(
		getListFrameworkMethodsQueryOptions("PyPSA", { descriptions: true }),
	);
	const latest = useQuery(latestRunQueryOptions(project, name));
	const n = version.data?.version_number;
	const declared = methods.data?.items;

	return (
		<>
			<DialogHeader>
				<DialogTitle>{saveFirst?.heading ?? t`Solve ${name}?`}</DialogTitle>
				{saveFirst === undefined && (
					<DialogDescription>
						{n !== undefined &&
							t`This solves v${i18n.number(n)}, the current version of ${name}.`}
					</DialogDescription>
				)}
			</DialogHeader>
			{(declared === undefined && !methods.isError) ||
			(latest.data === undefined && !latest.isError) ? (
				<div className="flex flex-col gap-4">
					{saveFirst?.fields}
					<Skeleton className="h-14" />
					<Skeleton className="h-14" />
					<Skeleton className="h-24 rounded-xl" />
					<DialogFooter>
						<Button
							type="button"
							variant={saveFirst === undefined ? "ghost" : "outline"}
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
				</div>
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
					onMoved={setPinned}
					onDone={onDone}
					saveFirst={saveFirst}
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
	onMoved,
	onDone,
	saveFirst,
}: {
	project: string;
	name: string;
	versionId: string;
	methods: RunMethod[];
	last: Run | undefined;
	resultsRunId: string | null | undefined;
	post: Post;
	onMoved: (versionId: string | undefined) => void;
	onDone: () => void;
	saveFirst: SaveFirst | undefined;
}) {
	const { t, i18n } = useLingui();
	const valueLabel = useOptionValueLabel();
	const queryClient = useQueryClient();
	const availability = useQuery({
		...getListNetworkMethodsQueryOptions(project, name),
		staleTime: 0,
	});
	const runs = useQuery(networkRunsQueryOptions(project, name));
	const [alert, setAlert] = useState<string>();
	const [refused, setRefused] = useState<{ method: string; detail: string }>();
	const [refusals, setRefusals] = useState<Record<string, string>>({});
	const [advanced, setAdvanced] = useState(false);
	// The save landed but the network moved on before the solve: nothing is left to try.
	const [overtaken, setOvertaken] = useState(false);
	const [methods] = useState(declared);

	const optionsOf = (method: string) =>
		methods.find((each) => each.name === method)?.options ?? [];

	const started = async (run: Run) => {
		const latestKey = latestRunQueryOptions(project, name).queryKey;
		await queryClient.cancelQueries({ queryKey: latestKey });
		queryClient.setQueryData(latestKey, {
			items: [run],
			total: 1,
			limit: 1,
			offset: 0,
		});
		void queryClient.invalidateQueries({ queryKey: getListRunsQueryKey() });
		if (!isInFlight(run))
			void invalidatePath(queryClient, getListProjectsQueryKey()[0]);
		(saveFirst?.onSolved ?? onDone)();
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
	// an unanswered POST may have started.
	const runOn = async (version: string, known: string[] | undefined) => {
		if (known === undefined) return undefined;
		try {
			const runs = await queryClient.fetchQuery(
				networkRunsQueryOptions(project, name),
			);
			return runs.find(
				(run) => run.network?.version_id === version && !known.includes(run.id),
			);
		} catch {
			return undefined;
		}
	};
	const choiceOf = (method: string) =>
		choiceFor(
			optionsOf(method),
			method === last?.method ? last.solve_params : {},
		);
	const [defaults] = useState(() => {
		const method =
			methods.find((each) => each.name === last?.method)?.name ??
			methods[0]?.name ??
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
		onSubmit: async ({ value }) => {
			setAlert(undefined);
			setRefusals({});
			const options = optionsOf(value.method);
			const solve_params = solveParams(options, value.params);
			let solving = versionId;
			let nothingSaved = true;
			if (saveFirst !== undefined) {
				const result = await saveFirst.save();
				if (result === undefined) return;
				const saved = result.version;
				solving = saved;
				nothingSaved = !result.saved;
				// What the method can run on is judged again on the version just saved.
				try {
					const judged = await queryClient.fetchQuery({
						...getListNetworkMethodsQueryOptions(project, name),
						staleTime: 0,
					});
					const verdict = judged.items.find(
						(each) => each.name === value.method,
					);
					if (judged.version_id === saved && verdict?.is_available === false) {
						setRefused({ method: value.method, detail: verdict.detail });
						return;
					}
				} catch {}
			} else {
				try {
					const fresh = await queryClient.fetchQuery(
						networkRunsQueryOptions(project, name),
					);
					const chosen = methods.find((each) => each.name === value.method);
					if (
						chosen !== undefined &&
						repeatedRun(
							methods,
							fresh,
							{ version_id: versionId, results_run_id: resultsRunId },
							chosen,
							solve_params,
						) !== undefined
					) {
						return;
					}
				} catch {}
			}
			const method =
				value.method === (methods[0]?.name ?? "") ? undefined : value.method;
			const data =
				method === undefined && solve_params === undefined
					? undefined
					: { method, solve_params };
			if (post.versionId !== solving) {
				post.key = crypto.randomUUID();
				post.versionId = solving;
				post.unconfirmed = false;
			}
			if (saveFirst !== undefined && post.unconfirmed !== true)
				post.known = await runIdsOn(solving);
			post.posting = true;
			try {
				const run = await createRun(project, name, data, {
					headers: {
						"Idempotency-Key": post.key,
						"If-Match": `"${solving}"`,
					},
				});
				post.key = crypto.randomUUID();
				post.unconfirmed = false;
				await started(run);
			} catch (error) {
				void queryClient.invalidateQueries({
					queryKey: latestRunQueryOptions(project, name).queryKey,
				});
				const problem = problemOf(error);
				const unconfirmed = post.unconfirmed === true;
				if (problem?.status !== undefined && problem.status < 500) {
					post.key = crypto.randomUUID();
					post.unconfirmed = false;
				} else {
					post.unconfirmed = true;
				}
				if (problem?.type === "/problems/precondition-failed") {
					if (saveFirst !== undefined) {
						setOvertaken(true);
						if (unconfirmed) {
							const run = await runOn(solving, post.known);
							if (run !== undefined) {
								await started(run);
								return;
							}
							setAlert(
								nothingSaved
									? t`Whether the solve started could not be confirmed.`
									: t`The version was saved, but whether the solve started could not be confirmed.`,
							);
							return;
						}
						setAlert(
							nothingSaved
								? t`${name} now has a newer version, so nothing was solved.`
								: t`The version was saved, but ${name} now has a newer version, so nothing was solved.`,
						);
						return;
					}
					try {
						const fresh = await queryClient.fetchQuery({
							...getGetNetworkQueryOptions(project, name),
							staleTime: 0,
						});
						onMoved(fresh.version_id ?? undefined);
						setRefused(undefined);
						void queryClient.invalidateQueries({
							queryKey: getListNetworkMethodsQueryKey(project, name),
						});
						setAlert(
							t`${name} changed since you opened this, so nothing was solved.`,
						);
					} catch (reading) {
						setAlert(
							problemOf(reading)?.detail ??
								t`${name} changed since you opened this, and could not be read again.`,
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
						detail: problem.detail ?? problem.title ?? "",
					});
					return;
				}
				const refusal = solveRefusal(error, options);
				if (refusal !== undefined) {
					setRefusals(refusal.fields);
					setAlert(refusal.form);
					return;
				}
				setAlert(problem?.detail ?? t`Could not start the solve. Try again.`);
			} finally {
				post.posting = false;
			}
		},
	});

	const values = useStore(form.store, (state) => state.values);
	const submitting = useStore(form.store, (state) => state.isSubmitting);
	const locked = submitting || saveFirst?.busy === true;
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
	const judged =
		availability.data?.version_id === versionId
			? availability.data.items.find((each) => each.name === values.method)
			: undefined;
	const unavailable =
		refused?.method === values.method
			? refused.detail
			: saveFirst === undefined && judged?.is_available === false
				? judged.detail
				: undefined;
	const repeated =
		saveFirst !== undefined || method === undefined || runs.data === undefined
			? undefined
			: repeatedRun(
					methods,
					runs.data,
					{ version_id: versionId, results_run_id: resultsRunId },
					method,
					solveParams(options, values.params),
				);
	const chosen = Object.keys(solveParams(options, values.params) ?? {}).filter(
		(name) => layout.rest.some((option) => option.name === name),
	).length;

	const help = (option: SolveOption) => {
		const blocked = blockingCondition(option, options, values.params);
		if (blocked === undefined) return option.description;
		const name =
			options.find((each) => each.name === blocked.option)?.label ??
			blocked.option;
		const [first, second, ...others] = blocked.values.map((each) =>
			typeof each === "boolean"
				? each
					? t`on`
					: t`off`
				: valueLabel(String(each)),
		);
		if (second === undefined) return t`Applies only when ${name} is ${first}.`;
		if (others.length === 0)
			return t`Applies only when ${name} is ${first} or ${second}.`;
		const allowed = [first, second, ...others].join(", ");
		return t`Applies only when ${name} is one of ${allowed}.`;
	};
	const optionField = (option: SolveOption, top = false) => (
		<form.Field key={option.name} name={`params.${option.name}`}>
			{(field) => {
				const refusal = refusalOf(option);
				return (
					<SolveOptionField
						id={field.name}
						option={option}
						value={field.state.value}
						errors={
							refusal === undefined
								? field.state.meta.errors
								: [{ message: refusal }]
						}
						help={help(option)}
						disabled={isBlocked(option) || locked}
						top={top}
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
			{layout.rest.map((option) => optionField(option))}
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
					<span className="-mb-2 font-medium text-sm">{t`Solve options`}</span>
				)}
				{methods.length === 0 ? (
					<p className="text-muted-foreground">
						{t`Could not read the solve options. Solve with the defaults.`}
					</p>
				) : (
					<FieldGroup className="gap-4">
						<FloatingField
							htmlFor="method"
							label={t`Method`}
							end={
								<FieldHelp
									label={t`Method`}
									description={method?.description}
								/>
							}
							invalid={unavailable !== undefined}
							below={
								unavailable !== undefined && (
									<FieldError id="method-error">{unavailable}</FieldError>
								)
							}
						>
							<ItemsSelect
								id="method"
								className="w-full rounded-lg px-3 data-[size=default]:h-11.5"
								value={values.method}
								disabled={locked}
								items={methods.map((each) => ({
									value: each.name,
									label: each.label,
								}))}
								aria-invalid={unavailable !== undefined}
								aria-describedby={
									unavailable === undefined ? undefined : "method-error"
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
						</FloatingField>
						{layout.top.map((option) => optionField(option, true))}
					</FieldGroup>
				)}
				{layout.rest.length === 0 ? null : layout.advanced ? (
					<SolveAdvanced
						open={advanced || advancedInvalid}
						chosen={chosen}
						onOpenChange={setAdvanced}
					>
						{rest}
					</SolveAdvanced>
				) : (
					<div className="rounded-xl bg-background px-3 py-4">{rest}</div>
				)}
			</div>
			<DialogFooter>
				{repeated !== undefined && (
					<p
						id="repeated-run"
						role="status"
						className="text-muted-foreground text-sm sm:me-auto sm:self-center"
					>
						{t`Run ${shortId(repeated.id)} already solved this version with these options.`}
					</p>
				)}
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(submitting) => (
						<>
							<Button
								type="button"
								variant={saveFirst === undefined ? "ghost" : "outline"}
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
								disabled={
									submitting ||
									overtaken ||
									saveFirst?.disabled === true ||
									versionId === "" ||
									unavailable !== undefined ||
									repeated !== undefined ||
									runs.isPending
								}
								aria-describedby={
									repeated === undefined ? undefined : "repeated-run"
								}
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
		</form>
	);
}
