import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetWorkflowRunGraphQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useState } from "react";
import { hasDefault } from "@/features/workflows/form";
import type { RunRequest } from "@/features/workflows/use-workflow-run-starts";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Switch } from "@/ui/switch";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

type Network = { project: string; name: string; version_id?: string | null };

const networkKey = ({ project, name, version_id }: Network) =>
	JSON.stringify(
		version_id == null ? [project, name] : [project, name, version_id],
	);

// As the server reads a framework's name.
const frameworkName = (name: string) => name.trim().toLowerCase();

const isNetwork = (
	value: unknown,
): value is Network & Record<string, unknown> =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as Network).project === "string" &&
	typeof (value as Network).name === "string";

// The value a field starts at, and whether leaving it out runs it: on a Run from, the one
// the earlier run gave, which the server takes for a field left out; otherwise the default.
type Held = { value: unknown; omits: boolean } | undefined;

// What a field starts from on a Run from: the earlier run's values, unread when that read
// failed, and the inputs the server has refused since the dialog opened.
type Earlier = {
	values: Record<string, unknown> | undefined;
	refused: ReadonlySet<string>;
};

const NO_FIT = Symbol("no fit");

const TRUE_WORDS = new Set(["1", "on", "t", "true", "y", "yes"]);
const FALSE_WORDS = new Set(["0", "off", "f", "false", "n", "no"]);
const WHOLE = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * An earlier run's value as the server reads it through the variable's type now (pydantic's
 * lax mode), or `NO_FIT` where the server refuses it or this cannot tell. A value taken
 * for one that fits would be shown as one thing and run as another, so a doubtful case
 * does not fit.
 */
function asType(variable: WorkflowVariable, value: unknown): unknown {
	switch (variable.type) {
		case "bool":
			if (typeof value === "boolean") return value;
			if (value === 0 || value === 1) return value === 1;
			if (typeof value === "string") {
				const word = value.toLowerCase();
				if (TRUE_WORDS.has(word)) return true;
				if (FALSE_WORDS.has(word)) return false;
			}
			return NO_FIT;
		case "int":
			if (typeof value === "boolean") return Number(value);
			if (Number.isSafeInteger(value)) return value;
			if (typeof value === "string" && WHOLE.test(value)) {
				const whole = Number(value);
				return Number.isSafeInteger(whole) ? whole : NO_FIT;
			}
			return NO_FIT;
		case "float":
			if (typeof value === "boolean") return Number(value);
			if (typeof value === "number" && Number.isFinite(value)) return value;
			if (typeof value === "string" && DECIMAL.test(value))
				return Number(value);
			return NO_FIT;
		case "str":
			return typeof value === "string" && !/[\r\n]/.test(value)
				? value
				: NO_FIT;
		case "NetworkRef":
			return isNetwork(value) ? value : NO_FIT;
		default:
			// An Enum's members are not in the form; the server's refusal names the field.
			return value;
	}
}

function heldOf(
	variable: WorkflowVariable,
	earlier: Earlier | undefined,
): Held {
	const byDefault = (omits: boolean) =>
		hasDefault(variable) ? { value: variable.default, omits } : undefined;
	if (earlier === undefined) return byDefault(true);
	const { values, refused } = earlier;
	// Unread, the fields show the defaults, so each is sent to run what is shown.
	if (values === undefined) return byDefault(false);
	if (!Object.hasOwn(values, variable.name)) return byDefault(true);
	const value = refused.has(variable.name)
		? NO_FIT
		: asType(variable, values[variable.name]);
	return value === NO_FIT ? byDefault(false) : { value, omits: true };
}

function startingText(variable: WorkflowVariable, held: Held): string {
	const value = held?.value;
	if (value === undefined || value === null) return "";
	if (variable.type === "NetworkRef")
		return isNetwork(value) ? networkKey(value) : "";
	return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * The value a field's text gives its input, undefined to leave the input out so the
 * server takes the value the field started at, or the refusal when it has none or the
 * text does not parse. Emptied, a field with a default sends it, since leaving it out
 * could take an earlier run's value instead.
 */
function readValue(
	variable: WorkflowVariable,
	text: string,
	held: Held,
): { value?: unknown; refusal?: "number" | "whole" | "network" | "value" } {
	if (held?.omits === true && text === startingText(variable, held)) return {};
	if (variable.type === "bool") return { value: text === "true" };
	if (text.trim() === "") {
		if (!hasDefault(variable))
			return {
				refusal:
					variable.type === "NetworkRef"
						? "network"
						: variable.type === "int"
							? "whole"
							: variable.type === "float"
								? "number"
								: "value",
			};
		return held?.omits === true && held.value === variable.default
			? {}
			: { value: variable.default };
	}
	switch (variable.type) {
		case "NetworkRef": {
			const [project, name, version_id] = JSON.parse(text) as string[];
			return {
				value: {
					project,
					name,
					...(version_id !== undefined && { version_id }),
				},
			};
		}
		case "int":
		case "float": {
			const number = Number(text.trim());
			if (!Number.isFinite(number))
				return { refusal: variable.type === "int" ? "whole" : "number" };
			// Number rounds a long fraction onto a whole number, so the text is checked as typed.
			if (
				variable.type === "int" &&
				(!Number.isSafeInteger(number) ||
					(/\.\d*[1-9]/.test(text) && !/e/i.test(text)))
			)
				return { refusal: "whole" };
			return { value: number };
		}
		default:
			return { value: text };
	}
}

/** Asks for the workflow's inputs before a run, each starting at its default. */
export function WorkflowRunValuesDialog({
	request,
	form,
	errors,
	detail,
	savesFirst,
	onRun,
	onClose,
}: {
	request: RunRequest | undefined;
	form: WorkflowForm;
	errors: Record<string, string>;
	// The server's refusal when none of its errors names a field the dialog shows.
	detail: string | undefined;
	savesFirst: boolean;
	onRun: (values: Record<string, unknown>) => void;
	onClose: () => void;
}) {
	// Only what the start's refusal read: a read that lands once the form is open would
	// not reach the fields.
	const earlier = useQuery({
		...getGetWorkflowRunGraphQueryOptions(request?.from?.runId ?? ""),
		enabled: false,
		select: (graph) => graph.values,
	}).data;
	return (
		<Dialog
			open={request !== undefined}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DialogContent className="sm:max-w-120">
				{request !== undefined && (
					<WorkflowRunValuesForm
						form={form}
						isFrom={request.from !== undefined}
						earlier={earlier}
						errors={errors}
						detail={detail}
						savesFirst={savesFirst}
						onRun={onRun}
						onClose={onClose}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function WorkflowRunValuesForm({
	form: workflow,
	isFrom,
	earlier: earlierValues,
	errors,
	detail,
	savesFirst,
	onRun,
	onClose,
}: {
	form: WorkflowForm;
	isFrom: boolean;
	earlier: Record<string, unknown> | undefined;
	errors: Record<string, string>;
	detail: string | undefined;
	savesFirst: boolean;
	onRun: (values: Record<string, unknown>) => void;
	onClose: () => void;
}) {
	const { t } = useLingui();
	const project = routeApi.useParams({ select: (params) => params.project });
	const networks = useQuery(getListNetworksQueryOptions(project)).data?.items;
	const { variables } = workflow;
	// The server's refusal of a field holds until the field changes, or the next refusal.
	const [answered, setAnswered] = useState(errors);
	const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
	// Every input refused while the dialog is open, so one refused once is never left to
	// inherit the value refused again.
	const [refused, setRefused] = useState<ReadonlySet<string>>(
		() => new Set(Object.keys(errors)),
	);
	if (answered !== errors) {
		setAnswered(errors);
		setChanged(new Set());
		setRefused((held) => new Set([...held, ...Object.keys(errors)]));
	}
	const earlier: Earlier | undefined = isFrom
		? { values: earlierValues, refused }
		: undefined;
	const refusals = {
		number: t`Enter a number.`,
		whole: t`Enter a whole number.`,
		network: t`Choose a network.`,
		value: t`Enter a value.`,
	};
	const values = useForm({
		defaultValues: Object.fromEntries(
			variables.map((variable) => [
				variable.name,
				startingText(variable, heldOf(variable, earlier)),
			]),
		) as Record<string, string>,
		onSubmit: ({ value }) => {
			const sent: Record<string, unknown> = {};
			for (const variable of variables) {
				const read = readValue(
					variable,
					value[variable.name] ?? "",
					heldOf(variable, earlier),
				);
				if (read.value !== undefined) sent[variable.name] = read.value;
			}
			onRun(sent);
		},
	});
	const choices = (variable: WorkflowVariable) => {
		const listed = (networks ?? [])
			.filter(
				(network) =>
					variable.framework === undefined ||
					frameworkName(network.framework) ===
						frameworkName(variable.framework),
			)
			.map(({ project: owner, name }) => ({ project: owner, name }));
		const offered: Network[] = [];
		for (const value of [heldOf(variable, earlier)?.value, variable.default]) {
			if (
				isNetwork(value) &&
				![...offered, ...listed].some(
					(each) => networkKey(each) === networkKey(value),
				)
			)
				offered.push({
					project: value.project,
					name: value.name,
					version_id:
						typeof value.version_id === "string" ? value.version_id : null,
				});
		}
		return [...offered, ...listed];
	};
	const networkLabel = (network: Network) =>
		network.version_id == null
			? `${network.project} / ${network.name}`
			: t`${network.project} / ${network.name} (pinned version)`;
	return (
		<form
			noValidate
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				void values.handleSubmit();
			}}
		>
			<DialogHeader>
				<DialogTitle>{t`Run ${workflow.name}`}</DialogTitle>
			</DialogHeader>
			{variables.map((variable) => (
				<values.Field
					key={variable.name}
					name={variable.name}
					validators={{
						onSubmit: ({ value }) => {
							const refusal = readValue(
								variable,
								value,
								heldOf(variable, earlier),
							).refusal;
							return refusal === undefined ? undefined : refusals[refusal];
						},
					}}
				>
					{(field) => {
						const id = `run-value-${variable.name}`;
						const problem =
							field.state.meta.errors[0] ??
							(changed.has(variable.name) ? undefined : errors[variable.name]);
						const change = (next: string) => {
							setChanged((held) => new Set(held).add(variable.name));
							field.handleChange(next);
						};
						const described = problem === undefined ? undefined : `${id}-error`;
						return (
							<div className="grid gap-1.5">
								<Label htmlFor={id}>{variable.name}</Label>
								{variable.type === "NetworkRef" ? (
									<Select
										value={field.state.value}
										items={choices(variable).map((network) => ({
											value: networkKey(network),
											label: networkLabel(network),
										}))}
										onValueChange={(next) => change(String(next ?? ""))}
									>
										<SelectTrigger
											id={id}
											className="w-full"
											aria-invalid={problem !== undefined}
											aria-describedby={described}
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{choices(variable).map((network) => (
												<SelectItem
													key={networkKey(network)}
													value={networkKey(network)}
												>
													{networkLabel(network)}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								) : variable.type === "bool" ? (
									<Switch
										id={id}
										checked={field.state.value === "true"}
										onCheckedChange={(checked) =>
											change(checked ? "true" : "false")
										}
									/>
								) : (
									<Input
										id={id}
										value={field.state.value}
										inputMode={
											variable.type === "int" || variable.type === "float"
												? "decimal"
												: undefined
										}
										aria-invalid={problem !== undefined}
										aria-describedby={described}
										onChange={(event) => change(event.target.value)}
										onBlur={field.handleBlur}
									/>
								)}
								{problem !== undefined && (
									<p
										id={described}
										role="alert"
										className="text-xs text-destructive"
									>
										{String(problem)}
									</p>
								)}
							</div>
						);
					}}
				</values.Field>
			))}
			{detail !== undefined && (
				<p role="alert" className="text-xs text-destructive">
					{detail}
				</p>
			)}
			<DialogFooter>
				<Button type="button" variant="outline" onClick={onClose}>
					{t`Cancel`}
				</Button>
				<Button type="submit">{savesFirst ? t`Save and run` : t`Run`}</Button>
			</DialogFooter>
		</form>
	);
}
