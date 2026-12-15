import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import type { WorkflowFunctionParameter } from "@tz-ps-conductor/sdk/generated/model/workflowFunctionParameter";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { getListWorkflowParameterTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { NETWORK_TYPE } from "@/features/workflows/constants";
import { findNodeGenerating } from "@/features/workflows/form";
import {
	addParameter,
	isParameterName,
	type ParameterRemoval,
	readFunctions,
	removeParameter,
	renameParameter,
	setParameterDefault,
	setParameterType,
} from "@/features/workflows/functions";
import {
	keyedProblems,
	type WorkflowProblem,
} from "@/features/workflows/problems";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { Button } from "@/ui/button";
import { PlusIcon, XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";

const NO_DEFAULT = "none";

const onEnter =
	(commit: () => void) => (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
		event.preventDefault();
		commit();
	};

const writeDefault = (value: WorkflowValue | undefined) =>
	value === undefined || value === null ? "" : String(value);

function ParameterRow({
	fn,
	parameter,
	problems,
	onRename,
}: {
	fn: WorkflowFunction;
	parameter: WorkflowFunctionParameter;
	problems: WorkflowProblem[];
	onRename: (next: string) => void;
}) {
	const { t } = useLingui();
	const { edit, form, isReadOnly } = useWorkflowEditing();
	const types =
		useQuery({
			...getListWorkflowParameterTypesQueryOptions(),
			staleTime: "static",
		}).data?.items ?? [];
	const nameId = useId();
	const defaultId = useId();
	const defaultMessageId = useId();
	const messageId = useId();
	const [refusal, setRefusal] = useState<string>();
	const [defaultRefusal, setDefaultRefusal] = useState<string>();
	const { name, type } = parameter;
	const isNetworkInput =
		type === NETWORK_TYPE && fn.parameters[0]?.name === name;
	const held = Object.hasOwn(parameter, "default")
		? parameter.default
		: undefined;
	const heldText = writeDefault(held);
	const fields = useForm({ defaultValues: { name, default: heldText } });
	useEffect(() => {
		fields.setFieldValue("name", name);
	}, [fields, name]);
	// An undo or redo that changes only the type must also drop the default's refusal.
	const stored = JSON.stringify([type, heldText]);
	useEffect(() => {
		const [, text] = JSON.parse(stored) as [string, string];
		fields.setFieldValue("default", text);
		setDefaultRefusal(undefined);
	}, [fields, stored]);
	const isKnownType = types.some((each) => each.name === type);
	const typeItems = [
		...types.map((each) => ({ value: each.name, label: each.label })),
		...(isKnownType ? [] : [{ value: type, label: type }]),
	];
	const commitName = () => {
		const next = fields.state.values.name.trim();
		if (next === name) return setRefusal(undefined);
		if (!isParameterName(next))
			return setRefusal(
				t`Use lower-case letters, digits and single underscores, starting with a letter.`,
			);
		if (fn.parameters.some((other) => other.name === next))
			return setRefusal(t`Another parameter is called ${next}.`);
		const holder =
			form === null
				? undefined
				: readFunctions(form).find(
						(held) => held.name.replaceAll("-", "_") === next,
					)?.name;
		if (holder !== undefined)
			return setRefusal(
				t`In the generated code, ${next} would name both this parameter and the function ${holder}.`,
			);
		const generator =
			form === null ? undefined : findNodeGenerating(form, next);
		if (generator !== undefined)
			return setRefusal(
				t`In the generated code, ${next} would name both this parameter and the step ${generator}.`,
			);
		setRefusal(undefined);
		onRename(next);
		edit((current) => renameParameter(current, fn.name, name, next));
	};
	const commitDefault = () => {
		const typed = fields.state.values.default;
		// An unchanged field keeps the default it shows, so a stored "" stays one.
		if (typed === heldText) return setDefaultRefusal(undefined);
		const isNumber = type === "int" || type === "float";
		const text = isNumber ? typed.trim() : typed;
		let value: WorkflowValue | undefined = text === "" ? undefined : text;
		if (value !== undefined && isNumber) {
			const number = Number(text);
			if (type === "int" && !Number.isInteger(number))
				return setDefaultRefusal(t`Enter a whole number.`);
			if (!Number.isFinite(number))
				return setDefaultRefusal(t`Enter a number.`);
			value = number;
		}
		setDefaultRefusal(undefined);
		if (value !== held)
			edit((current) => setParameterDefault(current, fn.name, name, value));
	};
	const remove = () => {
		let blocked: Extract<ParameterRemoval, { blockedBy: string }> | undefined;
		edit((current) => {
			const removed = removeParameter(current, fn.name, name);
			if ("blockedBy" in removed) {
				blocked = removed;
				return current;
			}
			return removed.form;
		});
		if (blocked === undefined) return;
		const reader = blocked.blockedBy;
		const owner = fn.name;
		setRefusal(
			blocked.by === "result"
				? t`${name} cannot be removed: ${owner} gives it.`
				: t`${name} cannot be removed: ${reader} reads it.`,
		);
	};
	const messages = [
		...(refusal === undefined ? [] : [refusal]),
		...keyedProblems(problems).map(([, problem]) => problem.message),
	];
	const isInvalid = messages.length > 0;
	return (
		<div className="grid gap-1.5">
			<div className="flex items-center gap-2">
				<fields.Field name="name">
					{(field) => (
						<Input
							id={nameId}
							aria-label={t`Name of ${name}`}
							aria-invalid={isInvalid || undefined}
							aria-describedby={isInvalid ? messageId : undefined}
							disabled={isReadOnly}
							value={field.state.value}
							spellCheck={false}
							className="min-w-0 flex-1 font-mono"
							onChange={(event) => {
								setRefusal(undefined);
								field.handleChange(event.target.value);
							}}
							onBlur={() => {
								field.handleBlur();
								commitName();
							}}
							onKeyDown={onEnter(commitName)}
						/>
					)}
				</fields.Field>
				<Select
					value={type}
					items={typeItems}
					disabled={isReadOnly}
					onValueChange={(next) => {
						if (typeof next !== "string" || next === type) return;
						fields.setFieldValue("default", heldText);
						setDefaultRefusal(undefined);
						edit((current) => setParameterType(current, fn.name, name, next));
					}}
				>
					<SelectTrigger aria-label={t`Type of ${name}`} className="w-36">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{types.map((each) => (
							<SelectItem key={each.name} value={each.name}>
								{each.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				{!isReadOnly && !isNetworkInput && (
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`Remove ${name}`}
						onClick={remove}
					>
						<XIcon aria-hidden />
					</Button>
				)}
			</div>
			{isInvalid && (
				<div id={messageId} className="grid gap-1">
					{messages.map((message) => (
						<p key={message} className="text-xs text-destructive">
							{message}
						</p>
					))}
				</div>
			)}
			{type !== NETWORK_TYPE &&
				(type === "bool" ? (
					<Select
						value={held === undefined ? NO_DEFAULT : String(held)}
						items={[
							{ value: NO_DEFAULT, label: t`No default` },
							{ value: "true", label: t`yes` },
							{ value: "false", label: t`no` },
						]}
						disabled={isReadOnly}
						onValueChange={(next) =>
							edit((current) =>
								setParameterDefault(
									current,
									fn.name,
									name,
									next === NO_DEFAULT ? undefined : next === "true",
								),
							)
						}
					>
						<SelectTrigger
							aria-label={t`Default of ${name}`}
							className="w-full"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={NO_DEFAULT}>{t`No default`}</SelectItem>
							<SelectItem value="true">{t`yes`}</SelectItem>
							<SelectItem value="false">{t`no`}</SelectItem>
						</SelectContent>
					</Select>
				) : (
					<fields.Field name="default">
						{(field) => (
							<>
								<Input
									id={defaultId}
									aria-label={t`Default of ${name}`}
									aria-invalid={defaultRefusal !== undefined || undefined}
									aria-describedby={
										defaultRefusal === undefined ? undefined : defaultMessageId
									}
									disabled={isReadOnly}
									placeholder={t`No default`}
									inputMode={
										type === "int"
											? "numeric"
											: type === "float"
												? "decimal"
												: undefined
									}
									value={field.state.value}
									onChange={(event) => {
										setDefaultRefusal(undefined);
										field.handleChange(event.target.value);
									}}
									onBlur={() => {
										field.handleBlur();
										commitDefault();
									}}
									onKeyDown={onEnter(commitDefault)}
								/>
								{defaultRefusal !== undefined && (
									<p id={defaultMessageId} className="text-xs text-destructive">
										{defaultRefusal}
									</p>
								)}
							</>
						)}
					</fields.Field>
				))}
		</div>
	);
}

export function WorkflowFunctionParameters({
	fn,
	problems,
}: {
	fn: WorkflowFunction;
	problems: WorkflowProblem[];
}) {
	const { t } = useLingui();
	const { edit, isReadOnly } = useWorkflowEditing();
	// A row keeps its key through a rename and a move, so its fields keep the focus.
	const rowKeys = useRef(new Map<string, number>());
	const nextRowKey = useRef(0);
	const keyOf = (name: string) => {
		let key = rowKeys.current.get(name);
		if (key === undefined) {
			key = nextRowKey.current++;
			rowKeys.current.set(name, key);
		}
		return key;
	};
	return (
		<div className="grid gap-2">
			<span className="text-sm leading-none font-medium">{t`Parameters`}</span>
			{fn.parameters.map((parameter) => (
				<ParameterRow
					key={`${fn.name}/${keyOf(parameter.name)}`}
					onRename={(next) => {
						rowKeys.current.set(next, keyOf(parameter.name));
						rowKeys.current.delete(parameter.name);
					}}
					fn={fn}
					parameter={parameter}
					problems={problems.filter(
						(problem) => problem.parameter === parameter.name,
					)}
				/>
			))}
			{!isReadOnly && (
				<Button
					variant="ghost"
					className="w-fit"
					onClick={() => edit((current) => addParameter(current, fn.name))}
				>
					<PlusIcon aria-hidden />
					{t`Add a parameter`}
				</Button>
			)}
		</div>
	);
}
