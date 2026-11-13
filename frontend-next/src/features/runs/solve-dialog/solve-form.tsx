import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
	Network,
	Run,
	RunMethod,
	SolveOption,
} from "@tz-ps-composer/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-composer/sdk/generated/projects/projects";
import { getListFrameworkMethodsQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import {
	createRun,
	getListNetworkMethodsQueryKey,
	getListNetworkMethodsQueryOptions,
} from "@tz-ps-composer/sdk/generated/runs/runs";
import { type ReactNode, useState } from "react";
import { HelpTooltip } from "@/features/runs/solve-dialog/help-tooltip";
import { ItemsSelect } from "@/features/runs/solve-dialog/items-select";
import { OptionControl } from "@/features/runs/solve-dialog/option-control";
import { OptionRows } from "@/features/runs/solve-dialog/option-rows";
import { useOptionLabel } from "@/features/runs/solve-dialog/use-option-label";
import { useOptionValueLabel } from "@/features/runs/solve-dialog/use-option-value-label";
import {
	blockingCondition,
	choiceFor,
	controlOf,
	layOutOptions,
	problemOfChoice,
	solveParams,
	solveRefusal,
} from "@/features/runs/solve-dialog/utils";
import { isInFlight, latestRunQueryOptions } from "@/features/runs/utils";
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
import {
	Field,
	FieldContent,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldSet,
} from "@/ui/field";
import { ChevronDownIcon, PlayIcon, PlusIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

export interface Post {
	key: string;
	body?: string;
	posting?: boolean;
}

export function SolveForm({
	project,
	name,
	post,
	onDone,
}: {
	project: string;
	name: string;
	post: Post;
	onDone: () => void;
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
	const framework = network.data?.framework ?? "";
	const methods = useQuery({
		...getListFrameworkMethodsQueryOptions(framework, { descriptions: true }),
		enabled: framework !== "",
	});
	const latest = useQuery(latestRunQueryOptions(project, name));
	const n = version.data?.version_number;
	const declared = methods.data?.items;

	return (
		<>
			<DialogHeader>
				<DialogTitle>{t`Solve ${name}?`}</DialogTitle>
				<DialogDescription>
					{n !== undefined &&
						t`This solves v${i18n.number(n)}, the current version of ${name}.`}
				</DialogDescription>
			</DialogHeader>
			{(declared === undefined && !methods.isError) ||
			(latest.data === undefined && !latest.isError) ? (
				<div className="flex flex-col gap-4">
					<Skeleton className="h-14" />
					<Skeleton className="h-14" />
					<Skeleton className="h-24 rounded-xl" />
				</div>
			) : (
				<OptionsForm
					project={project}
					name={name}
					versionId={versionId}
					methods={declared ?? []}
					last={latest.data?.items[0]}
					post={post}
					onMoved={setPinned}
					onDone={onDone}
				/>
			)}
		</>
	);
}

function OptionsForm({
	project,
	name,
	versionId,
	methods,
	last,
	post,
	onMoved,
	onDone,
}: {
	project: string;
	name: string;
	versionId: string;
	methods: RunMethod[];
	last: Run | undefined;
	post: Post;
	onMoved: (versionId: string | undefined) => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const optionLabel = useOptionLabel();
	const valueLabel = useOptionValueLabel();
	const queryClient = useQueryClient();
	const availability = useQuery({
		...getListNetworkMethodsQueryOptions(project, name),
		staleTime: 0,
	});
	const [alert, setAlert] = useState<string>();
	const [refused, setRefused] = useState<{ method: string; detail: string }>();
	const [advanced, setAdvanced] = useState(false);

	const optionsOf = (method: string) =>
		methods.find((each) => each.name === method)?.options ?? [];
	const choiceOf = (method: string) =>
		choiceFor(
			optionsOf(method),
			method === last?.method ? last.solve_params : {},
		);
	const [defaults] = useState(() => {
		const method =
			methods.find(
				(each) => each.name === last?.method && each.options.length > 0,
			)?.name ??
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
								? problemOfChoice(option, value.params[option.name] ?? "")
								: undefined;
						return problem
							? [[`params.${option.name}`, { message: i18n._(problem) }]]
							: [];
					}),
				);
				return Object.keys(fields).length > 0 ? { fields } : undefined;
			},
		},
		onSubmit: async ({ value, formApi }) => {
			setAlert(undefined);
			const options = optionsOf(value.method);
			const solve_params = solveParams(options, value.params);
			const method =
				value.method === (methods[0]?.name ?? "") ? undefined : value.method;
			const data =
				method === undefined && solve_params === undefined
					? undefined
					: { method, solve_params };
			const body = JSON.stringify({ data, versionId });
			if (post.body !== undefined && post.body !== body) {
				post.key = crypto.randomUUID();
			}
			post.body = body;
			post.posting = true;
			try {
				const run = await createRun(project, name, data, {
					headers: {
						"Idempotency-Key": post.key,
						"If-Match": `"${versionId}"`,
					},
				});
				queryClient.setQueryData(
					latestRunQueryOptions(project, name).queryKey,
					{
						items: [run],
						total: 1,
						limit: 1,
						offset: 0,
					},
				);
				if (!isInFlight(run))
					void invalidatePath(queryClient, getListProjectsQueryKey()[0]);
				onDone();
			} catch (error) {
				void queryClient.invalidateQueries({
					queryKey: latestRunQueryOptions(project, name).queryKey,
				});
				const problem = problemOf(error);
				if (problem?.status !== undefined && problem.status < 500) {
					post.key = crypto.randomUUID();
					post.body = undefined;
				}
				if (problem?.type === "/problems/precondition-failed") {
					try {
						const fresh = await queryClient.fetchQuery({
							...getGetNetworkQueryOptions(project, name),
							staleTime: 0,
						});
						onMoved(fresh.version_id ?? undefined);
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
					for (const [option, message] of Object.entries(refusal.fields)) {
						formApi.setFieldMeta(`params.${option}`, (meta) => ({
							...meta,
							errorMap: { ...meta.errorMap, onSubmit: { message } },
						}));
					}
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
	const options = optionsOf(values.method);
	const layout = layOutOptions(options);
	const advancedInvalid = useStore(form.store, (state) =>
		layout.rest.some(
			(option) => state.fieldMeta[`params.${option.name}`]?.isValid === false,
		),
	);
	const judged =
		availability.data?.version_id === versionId
			? availability.data.items.find((each) => each.name === values.method)
			: undefined;
	const unavailable =
		refused?.method === values.method
			? refused.detail
			: judged?.is_available === false
				? judged.detail
				: undefined;
	const chosen = Object.keys(solveParams(options, values.params) ?? {}).filter(
		(name) => layout.rest.some((option) => option.name === name),
	).length;

	const help = (option: SolveOption) => {
		const blocked = blockingCondition(option, options, values.params);
		if (blocked === undefined) return option.description;
		const name = optionLabel(blocked.option);
		const allowed = blocked.values
			.map((each) => valueLabel(String(each)))
			.join(t` or `);
		return t`Applies only when ${name} is ${allowed}.`;
	};
	const optionField = (option: SolveOption, top = false) => (
		<form.Field key={option.name} name={`params.${option.name}`}>
			{(field) => {
				const label = optionLabel(option.name);
				const disabled =
					blockingCondition(option, options, values.params) !== undefined;
				const isInvalid = !field.state.meta.isValid;
				const error = isInvalid && (
					<FieldError
						id={`${field.name}-error`}
						errors={field.state.meta.errors}
					/>
				);
				const control = (
					<OptionControl
						id={field.name}
						option={option}
						value={field.state.value}
						onValueChange={field.handleChange}
						onBlur={field.handleBlur}
						disabled={disabled}
						aria-invalid={isInvalid}
						aria-describedby={isInvalid ? `${field.name}-error` : undefined}
						className={
							top ? "w-full rounded-lg px-3 data-[size=default]:h-11.5" : "w-30"
						}
					/>
				);
				if (top) {
					return (
						<FloatingField
							id={field.name}
							label={label}
							help={help(option)}
							invalid={isInvalid}
							disabled={disabled}
							error={error}
						>
							{control}
						</FloatingField>
					);
				}
				const rows = Array.isArray(field.state.value) ? field.state.value : [];
				return controlOf(option) === "rows" ? (
					<FieldSet
						aria-labelledby={`${field.name}-label`}
						aria-describedby={isInvalid ? `${field.name}-error` : undefined}
						className="gap-1.5"
					>
						<div className="flex items-center justify-between gap-3">
							<div
								className={cn(
									"flex items-center gap-1.5 text-sm font-medium",
									disabled && "opacity-50",
								)}
							>
								<span id={`${field.name}-label`}>{label}</span>
								{rows.length > 0 && (
									<span className="inline-flex h-5.5 items-center rounded-full border border-border bg-card px-2 text-xs tabular-nums">
										{i18n.number(rows.length)}
									</span>
								)}
								<HelpTooltip label={label} help={help(option)} />
							</div>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={disabled}
								className="-me-2 text-brand hover:text-brand"
								onClick={() =>
									field.handleChange([
										...rows,
										{ id: crypto.randomUUID(), key: "", value: "" },
									])
								}
							>
								<PlusIcon />
								{t`Add option`}
							</Button>
						</div>
						{rows.length > 0 && (
							<OptionRows
								keys={option.allowed_keys ?? []}
								value={rows}
								onValueChange={field.handleChange}
								disabled={disabled}
							/>
						)}
						{error}
					</FieldSet>
				) : (
					<Field
						orientation="horizontal"
						data-invalid={isInvalid}
						data-disabled={disabled}
						className="has-[>[data-slot=field-content]]:items-center"
					>
						<FieldContent>
							<div className="flex items-center gap-1.5">
								<FieldLabel htmlFor={field.name}>{label}</FieldLabel>
								<HelpTooltip label={label} help={help(option)} />
							</div>
							{error}
						</FieldContent>
						{control}
					</Field>
				);
			}}
		</form.Field>
	);
	const rest = (
		<FieldGroup className="gap-3">
			{layout.rest.map((option) => optionField(option))}
		</FieldGroup>
	);
	const method = methods.find((each) => each.name === values.method);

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
				{alert !== undefined && (
					<p
						role="alert"
						className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
					>
						{alert}
					</p>
				)}
				{methods.length === 0 ? (
					<p className="text-muted-foreground">
						{t`Could not read the solve options. Solve with the defaults.`}
					</p>
				) : (
					<FieldGroup className="gap-4">
						<FloatingField
							id="method"
							label={t`Method`}
							help={method?.description}
							invalid={unavailable !== undefined}
							error={
								unavailable !== undefined && (
									<FieldError>{unavailable}</FieldError>
								)
							}
						>
							<ItemsSelect
								id="method"
								className="w-full rounded-lg px-3 data-[size=default]:h-11.5"
								value={values.method}
								items={methods.map((each) => ({
									value: each.name,
									label: each.label,
								}))}
								aria-invalid={unavailable !== undefined}
								onChange={(next) =>
									form.reset(
										{ method: next, params: choiceOf(next) },
										{ keepDefaultValues: true },
									)
								}
							/>
						</FloatingField>
						{layout.top.map((option) => optionField(option, true))}
					</FieldGroup>
				)}
				{layout.rest.length === 0 ? null : layout.advanced ? (
					<Advanced
						open={advanced || advancedInvalid}
						chosen={chosen}
						onOpenChange={setAdvanced}
					>
						{rest}
					</Advanced>
				) : (
					<div className="rounded-xl bg-background px-3 py-4">{rest}</div>
				)}
			</div>
			<DialogFooter>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(submitting) => (
						<>
							<Button
								type="button"
								variant="ghost"
								size="lg"
								disabled={submitting}
								onClick={onDone}
							>
								{t`Cancel`}
							</Button>
							<Button
								type="submit"
								size="lg"
								disabled={
									submitting || versionId === "" || unavailable !== undefined
								}
							>
								<PlayIcon className="fill-current" />
								{t`Solve`}
							</Button>
						</>
					)}
				</form.Subscribe>
			</DialogFooter>
		</form>
	);
}

function FloatingField({
	id,
	label,
	help,
	invalid,
	disabled = false,
	error,
	children,
}: {
	id: string;
	label: string;
	help: string | undefined;
	invalid: boolean;
	disabled?: boolean;
	error: ReactNode;
	children: ReactNode;
}) {
	return (
		<Field data-invalid={invalid} data-disabled={disabled}>
			<div className="group/float relative">
				{children}
				<FieldLabel
					htmlFor={id}
					className="absolute start-2 top-0 -translate-y-1/2 bg-card px-1.5 text-xs font-normal text-muted-foreground group-focus-within/float:text-brand"
				>
					{label}
				</FieldLabel>
				<span className="absolute end-2.5 top-0 flex -translate-y-1/2 bg-card px-1">
					<HelpTooltip label={label} help={help} />
				</span>
			</div>
			{error}
		</Field>
	);
}

function Advanced({
	open,
	chosen,
	onOpenChange,
	children,
}: {
	open: boolean;
	chosen: number;
	onOpenChange: (open: boolean) => void;
	children: ReactNode;
}) {
	const { t, i18n } = useLingui();
	return (
		<div className="flex flex-col gap-3 rounded-xl bg-background p-3">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => onOpenChange(!open)}
				className="flex items-center gap-2 rounded-md text-start font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
			>
				<ChevronDownIcon
					className={cn("size-4 transition-transform", open && "rotate-180")}
				/>
				{t`Advanced`}{" "}
				{chosen > 0 && (
					<span className="rounded-sm bg-brand-soft px-2 text-xs text-brand tabular-nums">
						{open ? i18n.number(chosen) : t`${i18n.number(chosen)} set`}
					</span>
				)}
			</button>
			<div hidden={!open}>{children}</div>
		</div>
	);
}
