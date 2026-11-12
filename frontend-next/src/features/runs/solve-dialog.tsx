import type { MessageDescriptor } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
	Network,
	Run,
	RunCreate,
	SolveOption,
	SolveOptionCondition,
} from "@tz-ps-composer/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListFrameworkMethodsQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import {
	createRun,
	getListNetworkMethodsQueryKey,
	getListNetworkMethodsQueryOptions,
} from "@tz-ps-composer/sdk/generated/runs/runs";
import { type ReactNode, useId, useRef, useState } from "react";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldSet,
	FieldTitle,
} from "@/ui/field";
import { FloatingField } from "@/ui/floating-field";
import {
	ChevronDownIcon,
	InfoIcon,
	PlayIcon,
	PlusIcon,
	XIcon,
} from "@/ui/icons";
import { Input } from "@/ui/input";
import { ScrollArea } from "@/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Switch } from "@/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import {
	invalidateLanded,
	isInFlight,
	latestRunQueryOptions,
} from "./latest-run";
import { optionLabel, useBlockedNote, useValueWords } from "./option-words";
import {
	blockingCondition,
	type ChoiceValue,
	choiceFromParams,
	choiceProblems,
	controlOf,
	layOutOptions,
	problemOfChoice,
	type RawRow,
	type SolveChoice,
	shownValue,
	solveParams,
	solveRefusal,
	UNCHOSEN,
} from "./solve-options";

export function SolveButton({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	const [opening, setOpening] = useState(0);
	// A post that got no answer may have queued a run, so its retry, even from a reopened
	// dialog, reuses the key and the server de-duplicates it. A changed body needs a new
	// key: the server answers 409 to a reused key with a different body.
	const post = useRef<Post>({ key: crypto.randomUUID() });
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !post.current.posting) setOpen(next);
			}}
		>
			<Button
				onClick={() => {
					setOpening(opening + 1);
					setOpen(true);
				}}
			>
				<PlayIcon className="fill-current" />
				{t`Solve`}
			</Button>
			<DialogContent className="sm:max-w-lg">
				<SolveForm
					key={opening}
					project={project}
					name={name}
					post={post.current}
					onDone={() => setOpen(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

interface Post {
	key: string;
	body?: string;
	posting?: boolean;
}

function SolveForm({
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
	// The version this opening confirms. A refetch of the network while the dialog is
	// open must not move it: only a refused post, which the person is told of, does.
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
	const availability = useQuery({
		...getListNetworkMethodsQueryOptions(project, name),
		staleTime: 0,
	});
	// D655: the dialog opens on the last run's method and options, when that method has any.
	// Kept from the first read, so a run landing while the dialog is open changes nothing.
	const latest = useQuery({
		...latestRunQueryOptions(project, name),
		refetchOnMount: false,
	});
	const [last, setLast] = useState<Run | null>();
	if (last === undefined && (latest.data !== undefined || latest.isError)) {
		setLast(latest.data?.items[0] ?? null);
	}
	const [methodName, setMethodName] = useState<string>();
	const declared = methods.data?.items;
	const remembered = declared?.find(
		(each) => each.name === last?.method && each.options.length > 0,
	);
	const method =
		methodName === undefined
			? (remembered ?? declared?.[0])
			: declared?.find((each) => each.name === methodName);
	const options = method?.options ?? [];
	const layout = layOutOptions(options);
	const form = useForm({ defaultValues: { solve: {} as SolveChoice } });
	const touched = useStore(form.store, (state) => state.values.solve);
	const choice: SolveChoice = {
		...(last != null && method?.name === last.method
			? choiceFromParams(options, last.solve_params)
			: {}),
		...touched,
	};
	const [refusals, setRefusals] = useState<Record<string, string>>({});
	const [methodRefusal, setMethodRefusal] = useState<string>();
	const [alert, setAlert] = useState<string>();
	const [advanced, setAdvanced] = useState(false);
	const [busy, setBusy] = useState(false);

	const judged =
		availability.data?.version_id === versionId
			? availability.data.items.find((each) => each.name === method?.name)
			: undefined;
	const unavailable =
		methodRefusal ??
		(judged?.is_available === false ? judged.detail : undefined);

	const refuse = (fields: Record<string, string>) => {
		setRefusals(fields);
		if (layout.advanced.some((option) => fields[option.name] !== undefined)) {
			setAdvanced(true);
		}
	};

	const edit = (option: string, value: ChoiceValue) => {
		setRefusals(({ [option]: _, ...rest }) => rest);
		form.setFieldValue("solve", (solve) => ({ ...solve, [option]: value }));
	};

	const submit = async () => {
		if (method === undefined) return;
		setAlert(undefined);
		const problems = choiceProblems(options, choice);
		if (Object.keys(problems).length > 0) {
			refuse(
				Object.fromEntries(
					Object.entries(problems).map(([option, problem]) => [
						option,
						i18n._(problem),
					]),
				),
			);
			return;
		}
		const solve_params = solveParams(options, choice);
		const chosen = method === declared?.[0] ? undefined : method.name;
		const data: RunCreate | undefined =
			chosen === undefined && solve_params === undefined
				? undefined
				: { method: chosen, solve_params };
		const body = JSON.stringify({ data, versionId });
		if (post.body !== undefined && post.body !== body) {
			post.key = crypto.randomUUID();
		}
		post.body = body;
		try {
			const run = await createRun(project, name, data, {
				headers: {
					"Idempotency-Key": post.key,
					"If-Match": `"${versionId}"`,
				},
			});
			queryClient.setQueryData(latestRunQueryOptions(project, name).queryKey, {
				items: [run],
				total: 1,
				limit: 1,
				offset: 0,
			});
			if (!isInFlight(run)) void invalidateLanded(queryClient, project, name);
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
					setPinned(fresh.version_id ?? undefined);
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
				setMethodRefusal(problem.detail ?? problem.title);
				return;
			}
			const refused = solveRefusal(error, options);
			if (refused !== undefined) {
				refuse(refused.fields);
				setAlert(refused.form);
				return;
			}
			setAlert(problem?.detail ?? t`Could not start the solve. Try again.`);
		}
	};

	const n = version.data?.version_number;
	const chosen = Object.keys(solveParams(options, choice) ?? {}).filter(
		(name) => layout.advanced.some((option) => option.name === name),
	).length;
	const problemOfOption = (option: SolveOption) =>
		refusals[option.name] ??
		(choice[option.name] === undefined
			? undefined
			: problemOfChoice(option, choice[option.name] as ChoiceValue));
	const row = (option: SolveOption) => (
		<OptionRow
			key={option.name}
			option={option}
			value={shownValue(option, choice)}
			blocked={blockingCondition(option, options, choice)}
			error={problemOfOption(option)}
			disabled={busy}
			onChange={(value) => edit(option.name, value)}
		/>
	);
	const rows = (list: SolveOption[]) => (
		<FieldGroup className="gap-1">{list.map(row)}</FieldGroup>
	);

	return (
		<form
			noValidate
			className="contents"
			onSubmit={(event) => {
				event.preventDefault();
				if (busy) return;
				setBusy(true);
				post.posting = true;
				void submit().finally(() => {
					post.posting = false;
					setBusy(false);
				});
			}}
		>
			<DialogHeader>
				<DialogTitle>{t`Solve ${name}?`}</DialogTitle>
				<DialogDescription>
					{n !== undefined &&
						t`This solves v${i18n.number(n)}, the current version of ${name}.`}
				</DialogDescription>
			</DialogHeader>
			{declared === undefined || method === undefined || last === undefined ? (
				<p className="text-muted-foreground">
					{methods.isError
						? t`Could not read the solve options.`
						: t`Reading the solve options…`}
				</p>
			) : (
				// The first field's label sits above its border, and the scrollbar beside the
				// fields, both inside the scroll area.
				<ScrollArea className="-mt-2 -me-4 flex max-h-dialog-body min-h-0 flex-col">
					<div className="flex flex-col gap-5 pe-4 pt-2">
						{alert !== undefined && (
							<p
								role="alert"
								className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
							>
								{alert}
							</p>
						)}
						<div className="flex flex-col gap-4">
							<TopField
								label={t`Method`}
								help={method.description}
								error={unavailable}
								value={method.name}
								items={declared.map(({ name, label }) => ({
									value: name,
									label,
								}))}
								disabled={busy}
								onChange={(next) => {
									setMethodRefusal(undefined);
									setRefusals({});
									setMethodName(next);
								}}
							/>
							{layout.top.map((option) => (
								<TopOption
									key={option.name}
									option={option}
									value={shownValue(option, choice)}
									blocked={blockingCondition(option, options, choice)}
									error={problemOfOption(option)}
									disabled={busy}
									onChange={(value) => edit(option.name, value)}
								/>
							))}
						</div>
						{layout.shown.length > 0 && (
							<div className="rounded-xl bg-background px-3 py-4">
								{rows(layout.shown)}
							</div>
						)}
						{layout.advanced.length > 0 && (
							<Advanced
								open={advanced}
								chosen={chosen}
								onOpenChange={setAdvanced}
							>
								{rows(layout.advanced)}
							</Advanced>
						)}
					</div>
				</ScrollArea>
			)}
			<DialogFooter>
				<Button
					type="button"
					variant="ghost"
					size="lg"
					disabled={busy}
					onClick={onDone}
				>
					{t`Cancel`}
				</Button>
				<Button
					type="submit"
					size="lg"
					disabled={
						busy ||
						method === undefined ||
						last === undefined ||
						versionId === "" ||
						unavailable !== undefined
					}
				>
					<PlayIcon className="fill-current" />
					{t`Solve`}
				</Button>
			</DialogFooter>
		</form>
	);
}

function Help({ label, help }: { label: string; help: string | undefined }) {
	const { t } = useLingui();
	if (help === undefined) return null;
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<button
						type="button"
						aria-label={t`About ${label}`}
						className="flex text-foreground-faint hover:text-foreground"
					/>
				}
			>
				<InfoIcon className="size-3.25" strokeWidth={1.75} />
			</TooltipTrigger>
			<TooltipContent className="max-w-xs">{help}</TooltipContent>
		</Tooltip>
	);
}

function Choice({
	id,
	label,
	value,
	items,
	placeholder,
	describedBy,
	invalid,
	disabled,
	className,
	onChange,
}: {
	id?: string;
	label?: string;
	value: string;
	items: { value: string; label: string }[];
	placeholder?: string;
	describedBy?: string;
	invalid?: boolean;
	disabled: boolean;
	className?: string;
	onChange: (value: string) => void;
}) {
	return (
		<Select
			// Base UI shows the placeholder only for no value.
			value={placeholder !== undefined && value === UNCHOSEN ? null : value}
			items={items}
			disabled={disabled}
			onValueChange={(next) => onChange(String(next ?? UNCHOSEN))}
		>
			<SelectTrigger
				id={id}
				aria-label={label}
				aria-describedby={describedBy}
				aria-invalid={invalid}
				className={cn(
					className,
					placeholder !== undefined &&
						value === UNCHOSEN &&
						"text-foreground-faint",
				)}
			>
				<SelectValue placeholder={placeholder} />
			</SelectTrigger>
			<SelectContent>
				{items.map((item) => (
					<SelectItem key={item.value} value={item.value}>
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function TopField({
	label,
	help,
	error,
	...choice
}: {
	label: string;
	help: string | undefined;
	error: string | undefined;
	value: string;
	items: { value: string; label: string }[];
	disabled: boolean;
	onChange: (value: string) => void;
}) {
	const id = useId();
	const errorId = `${id}-error`;
	return (
		<FloatingField
			label={label}
			htmlFor={id}
			errorId={errorId}
			aside={
				help === undefined ? undefined : <Help label={label} help={help} />
			}
			error={error}
		>
			<Choice
				id={id}
				describedBy={error === undefined ? undefined : errorId}
				invalid={error !== undefined}
				{...choice}
			/>
		</FloatingField>
	);
}

function useItems(option: SolveOption) {
	const { t } = useLingui();
	const valueWords = useValueWords();
	const allowed =
		option.value_type === "boolean"
			? [
					{ value: "true", label: t`On` },
					{ value: "false", label: t`Off` },
				]
			: (option.allowed_values ?? []).map((each) => ({
					value: each,
					label: valueWords(each),
				}));
	return option.default == null
		? [{ value: UNCHOSEN, label: t`Default` }, ...allowed]
		: allowed;
}

function TopOption({
	option,
	value,
	blocked,
	error,
	disabled,
	onChange,
}: {
	option: SolveOption;
	value: ChoiceValue;
	blocked: SolveOptionCondition | undefined;
	error: string | MessageDescriptor | undefined;
	disabled: boolean;
	onChange: (value: ChoiceValue) => void;
}) {
	const { i18n } = useLingui();
	const blockedNote = useBlockedNote();
	return (
		<TopField
			label={optionLabel(option.name)}
			help={blocked === undefined ? option.description : blockedNote(blocked)}
			error={typeof error === "object" ? i18n._(error) : error}
			value={String(value)}
			items={useItems(option)}
			disabled={disabled || blocked !== undefined}
			onChange={onChange}
		/>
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
		<div
			className={cn(
				"flex flex-col rounded-xl bg-background",
				open ? "gap-3 px-3 py-4" : "p-0",
			)}
		>
			<button
				type="button"
				aria-expanded={open}
				onClick={() => onOpenChange(!open)}
				className={cn(
					"flex min-w-0 items-center gap-2 text-start text-form font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset",
					open
						? "-my-1 -ms-2 min-h-9 rounded-md px-2"
						: "min-h-11 rounded-xl px-4 transition-colors hover:bg-accent",
				)}
			>
				<ChevronDownIcon
					className={cn(
						"size-4 shrink-0 text-foreground-secondary transition-transform",
						open && "rotate-180",
					)}
					strokeWidth={2}
				/>
				{t`Advanced`}{" "}
				{chosen > 0 && (
					<span className="inline-flex h-5.5 shrink-0 items-center rounded-sm bg-brand-soft px-2 text-xs font-medium text-brand tabular-nums">
						{open ? i18n.number(chosen) : t`${i18n.number(chosen)} set`}
					</span>
				)}
			</button>
			{open && children}
		</div>
	);
}

function OptionRow({
	option,
	value,
	blocked,
	error,
	disabled,
	onChange,
}: {
	option: SolveOption;
	value: ChoiceValue;
	blocked: SolveOptionCondition | undefined;
	error: string | MessageDescriptor | undefined;
	disabled: boolean;
	onChange: (value: ChoiceValue) => void;
}) {
	const { t, i18n } = useLingui();
	const blockedNote = useBlockedNote();
	const items = useItems(option);
	const id = useId();
	const label = optionLabel(option.name);
	const off = disabled || blocked !== undefined;
	const kind = controlOf(option);
	const message = typeof error === "object" ? i18n._(error) : error;
	const invalid = message !== undefined;
	const describedBy =
		[blocked !== undefined && `${id}-note`, invalid && `${id}-error`]
			.filter(Boolean)
			.join(" ") || undefined;
	const notes = (
		<>
			{blocked !== undefined && (
				<FieldDescription id={`${id}-note`}>
					{blockedNote(blocked)}
				</FieldDescription>
			)}
			{invalid && <FieldError id={`${id}-error`}>{message}</FieldError>}
		</>
	);
	const help = <Help label={label} help={option.description} />;
	if (kind === "rows") {
		const rows = Array.isArray(value) ? value : [];
		return (
			<FieldSet
				aria-labelledby={`${id}-label`}
				aria-describedby={describedBy}
				data-disabled={blocked !== undefined}
				className="gap-1.5 py-1 data-[disabled=true]:opacity-60"
			>
				<div className="flex min-h-8 items-center justify-between gap-3">
					<FieldTitle className="gap-1.5 text-form font-normal text-foreground-secondary">
						<span id={`${id}-label`}>{label}</span>
						{rows.length > 0 && (
							<span className="inline-flex h-5.5 items-center rounded-sm border px-2 text-xs font-medium tabular-nums">
								{rows.length}
							</span>
						)}
						{help}
					</FieldTitle>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={off}
						className="-me-2 text-brand hover:text-brand"
						onClick={() => onChange([...rows, { key: "", value: "" }])}
					>
						<PlusIcon />
						{t`Add option`}
					</Button>
				</div>
				{rows.length > 0 && (
					<Rows
						option={option}
						rows={rows}
						disabled={off}
						onChange={onChange}
					/>
				)}
				{notes}
			</FieldSet>
		);
	}
	return (
		<Field
			orientation="horizontal"
			data-disabled={blocked !== undefined}
			data-invalid={invalid}
			className="min-h-8 gap-3"
		>
			<FieldContent>
				<div className="flex min-h-8 items-center gap-1.5">
					<FieldLabel
						htmlFor={id}
						className="text-form font-normal text-foreground-secondary"
					>
						{label}
					</FieldLabel>
					{help}
				</div>
				{notes}
			</FieldContent>
			{kind === "switch" ? (
				<Switch
					id={id}
					checked={value === true}
					aria-describedby={describedBy}
					aria-invalid={invalid}
					disabled={off}
					onCheckedChange={onChange}
					className="mt-1.25"
				/>
			) : kind === "select" ? (
				<Choice
					id={id}
					value={String(value)}
					items={items}
					describedBy={describedBy}
					invalid={invalid}
					disabled={off}
					className="mt-0.25 w-30"
					onChange={onChange}
				/>
			) : (
				<Input
					id={id}
					inputMode={kind === "number" ? "decimal" : "text"}
					placeholder={t`Default`}
					aria-describedby={describedBy}
					aria-invalid={invalid}
					value={String(value)}
					disabled={off}
					className="mt-0.25 w-30 tabular-nums"
					onChange={(event) => onChange(event.target.value)}
				/>
			)}
		</Field>
	);
}

function Rows({
	option,
	rows,
	disabled,
	onChange,
}: {
	option: SolveOption;
	rows: RawRow[];
	disabled: boolean;
	onChange: (rows: RawRow[]) => void;
}) {
	const { t } = useLingui();
	const keys = option.allowed_keys ?? [];
	const edit = (index: number, row: RawRow) =>
		onChange(rows.map((each, at) => (at === index ? row : each)));
	return (
		<div className="flex flex-col gap-1.5">
			{rows.map((row, index) => {
				const number = index + 1;
				return (
					// biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place
					<div key={index} className="flex items-center gap-1">
						{keys.length > 0 ? (
							<Choice
								label={t`Option name ${number}`}
								value={row.key}
								items={keys.map((key) => ({ value: key, label: key }))}
								placeholder={t`Name`}
								disabled={disabled}
								className="min-w-0 flex-1"
								onChange={(key) => edit(index, { ...row, key })}
							/>
						) : (
							<Input
								aria-label={t`Option name ${number}`}
								placeholder={t`Name`}
								className="min-w-0 flex-1"
								value={row.key}
								disabled={disabled}
								onChange={(event) =>
									edit(index, { ...row, key: event.target.value })
								}
							/>
						)}
						<Input
							aria-label={t`Option value ${number}`}
							placeholder={t`Value`}
							className="w-25 shrink-0 tabular-nums"
							value={row.value}
							disabled={disabled}
							onChange={(event) =>
								edit(index, { ...row, value: event.target.value })
							}
						/>
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							aria-label={t`Remove option ${number}`}
							disabled={disabled}
							onClick={() => onChange(rows.filter((_, at) => at !== index))}
						>
							<XIcon />
						</Button>
					</div>
				);
			})}
		</div>
	);
}
