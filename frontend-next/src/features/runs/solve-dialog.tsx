import type { MessageDescriptor } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
	Network,
	RunCreate,
	SolveOption,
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
import { latestRunQueryOptions } from "./latest-run";
import {
	blockedBy,
	type ChoiceValue,
	choiceProblems,
	controlOf,
	isMainOption,
	optionLabel,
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
	// Each opening starts from the defaults.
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
			<DialogContent>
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
	const [methodName, setMethodName] = useState<string>();
	const declared = methods.data?.items;
	const method =
		declared?.find((each) => each.name === methodName) ?? declared?.[0];
	const options = method?.options ?? [];
	const form = useForm({ defaultValues: { solve: {} as SolveChoice } });
	const choice = useStore(form.store, (state) => state.values.solve);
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
		if (
			options.some(
				(option) =>
					!isMainOption(option, options) && fields[option.name] !== undefined,
			)
		) {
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
	const main = options.filter((option) => isMainOption(option, options));
	const rest = options.filter((option) => !isMainOption(option, options));
	const field = (option: SolveOption, inline: boolean) => (
		<OptionField
			key={option.name}
			option={option}
			inline={inline}
			value={shownValue(option, choice)}
			blocked={blockedBy(option, options, choice)}
			error={
				refusals[option.name] ??
				(choice[option.name] === undefined
					? undefined
					: problemOfChoice(option, choice[option.name] as ChoiceValue))
			}
			disabled={busy}
			onChange={(value) => edit(option.name, value)}
		/>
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
			{declared === undefined || method === undefined ? (
				<p className="text-muted-foreground">
					{methods.isError
						? t`Could not read the solve options.`
						: t`Reading the solve options…`}
				</p>
			) : (
				<ScrollArea className="flex max-h-dialog-body min-h-0 flex-col">
					<div className="flex flex-col gap-4">
						{alert !== undefined && (
							<p
								role="alert"
								className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
							>
								{alert}
							</p>
						)}
						<Labelled
							label={t`Method`}
							help={method.description}
							error={unavailable}
							control={(id) => (
								<Choice
									id={id}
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
							)}
						/>
						{main.map((option) => field(option, false))}
						{rest.length > 0 && (
							<div className="flex flex-col gap-1 rounded-xl bg-muted p-2">
								<Button
									type="button"
									variant="ghost"
									className="justify-start"
									aria-expanded={advanced}
									onClick={() => setAdvanced(!advanced)}
								>
									<ChevronDownIcon
										className={cn(
											"text-foreground-secondary transition-transform",
											advanced && "rotate-180",
										)}
									/>
									{t`Advanced`}
								</Button>
								{advanced && (
									<div className="flex flex-col gap-2 px-2 pb-2">
										{rest.map((option) => field(option, true))}
									</div>
								)}
							</div>
						)}
					</div>
				</ScrollArea>
			)}
			<DialogFooter>
				<Button type="button" variant="ghost" disabled={busy} onClick={onDone}>
					{t`Cancel`}
				</Button>
				<Button
					type="submit"
					disabled={
						busy ||
						method === undefined ||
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
						className="text-muted-foreground hover:text-foreground"
					/>
				}
			>
				<InfoIcon className="size-3.5" />
			</TooltipTrigger>
			<TooltipContent className="max-w-xs">{help}</TooltipContent>
		</Tooltip>
	);
}

function Labelled({
	label,
	help,
	error,
	note,
	inline = false,
	control,
	children,
}: {
	label: string;
	help: string | undefined;
	error?: string;
	note?: string;
	inline?: boolean;
	control: (id: string) => ReactNode;
	children?: ReactNode;
}) {
	const id = useId();
	return (
		<div className="flex flex-col gap-1.5">
			<div
				className={cn(
					"flex items-center gap-1.5",
					inline ? "min-h-8 justify-between gap-3" : "justify-between",
				)}
			>
				<span className="flex min-w-0 items-center gap-1.5">
					<label htmlFor={id} className="text-foreground-secondary">
						{label}
					</label>
					{inline && <Help label={label} help={help} />}
				</span>
				{inline ? control(id) : <Help label={label} help={help} />}
			</div>
			{!inline && control(id)}
			{children}
			{note !== undefined && (
				<p className="text-xs text-muted-foreground">{note}</p>
			)}
			{error !== undefined && (
				<p className="text-xs text-destructive">{error}</p>
			)}
		</div>
	);
}

function Choice({
	id,
	label,
	value,
	items,
	disabled,
	className,
	onChange,
}: {
	id?: string;
	label?: string;
	value: string;
	items: { value: string; label: string }[];
	disabled: boolean;
	className?: string;
	onChange: (value: string) => void;
}) {
	return (
		<Select
			value={value}
			items={items}
			disabled={disabled}
			onValueChange={(next) => onChange(String(next ?? UNCHOSEN))}
		>
			<SelectTrigger
				id={id}
				aria-label={label}
				className={cn("w-full", className)}
			>
				<SelectValue />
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

function OptionField({
	option,
	inline,
	value,
	blocked,
	error,
	disabled,
	onChange,
}: {
	option: SolveOption;
	inline: boolean;
	value: ChoiceValue;
	blocked: MessageDescriptor | undefined;
	error: string | MessageDescriptor | undefined;
	disabled: boolean;
	onChange: (value: ChoiceValue) => void;
}) {
	const { t, i18n } = useLingui();
	const label = optionLabel(option.name);
	const off = disabled || blocked !== undefined;
	const kind = controlOf(option);
	const width = inline ? "w-30" : "w-full";
	const rows = Array.isArray(value) ? value : [];
	const control = (id: string) => {
		switch (kind) {
			case "switch":
				return (
					<Switch
						id={id}
						checked={value === true}
						disabled={off}
						onCheckedChange={onChange}
					/>
				);
			case "select": {
				const allowed =
					option.value_type === "boolean"
						? [
								{ value: "true", label: t`On` },
								{ value: "false", label: t`Off` },
							]
						: (option.allowed_values ?? []).map((each) => ({
								value: each,
								label: each,
							}));
				return (
					<Choice
						id={id}
						value={String(value)}
						items={
							option.default == null
								? [{ value: UNCHOSEN, label: t`Default` }, ...allowed]
								: allowed
						}
						disabled={off}
						className={width}
						onChange={onChange}
					/>
				);
			}
			case "rows":
				return (
					<Button
						type="button"
						variant="link"
						size="sm"
						disabled={off}
						onClick={() => onChange([...rows, { key: "", value: "" }])}
					>
						<PlusIcon />
						{t`Add option`}
					</Button>
				);
			default:
				return (
					<Input
						id={id}
						inputMode={kind === "number" ? "decimal" : "text"}
						aria-invalid={error !== undefined}
						value={String(value)}
						disabled={off}
						className={cn("tabular-nums", width)}
						onChange={(event) => onChange(event.target.value)}
					/>
				);
		}
	};
	return (
		<Labelled
			label={label}
			help={option.description}
			inline={inline || kind === "rows"}
			note={blocked && i18n._(blocked)}
			error={typeof error === "object" ? i18n._(error) : error}
			control={control}
		>
			{kind === "rows" && rows.length > 0 && (
				<Rows option={option} rows={rows} disabled={off} onChange={onChange} />
			)}
		</Labelled>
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
					<div key={index} className="flex items-center gap-2">
						{keys.length > 0 ? (
							<Choice
								label={t`Option name ${number}`}
								value={row.key}
								items={keys.map((key) => ({ value: key, label: key }))}
								disabled={disabled}
								className="min-w-0 flex-1 font-mono"
								onChange={(key) => edit(index, { ...row, key })}
							/>
						) : (
							<Input
								aria-label={t`Option name ${number}`}
								placeholder={t`Name`}
								className="min-w-0 flex-1 font-mono"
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
							className="w-30 font-mono"
							value={row.value}
							disabled={disabled}
							onChange={(event) =>
								edit(index, { ...row, value: event.target.value })
							}
						/>
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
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
