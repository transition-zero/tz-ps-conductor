import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { CanvasBlock } from "@/features/workflows/canvas-block";
import { CHIP, EDIT_ONLY } from "@/features/workflows/constants";
import { readFunctions } from "@/features/workflows/form";
import {
	buildFunctionScope,
	changeFunction,
	countUses,
	isFunctionName,
	isParameterName,
	listTakenNames,
	PARAMETER_TYPES,
	readParameterType,
	removeParameter,
	renameFunction,
	renameParameter,
} from "@/features/workflows/functions";
import type {
	ColumnItem,
	ColumnStep,
	Scope,
} from "@/features/workflows/layout";
import { ReferenceMenu } from "@/features/workflows/reference-menu";
import { enterCall, type PassPlace } from "@/features/workflows/statuses";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import {
	Choice,
	InlineInput,
	ReferenceChip,
	ValueControl,
} from "@/features/workflows/value-control";
import {
	buildReferenceValue,
	readReference,
} from "@/features/workflows/values";
import { cn } from "@/lib/utils";
import { FunctionSquareIcon, PlusIcon, XIcon } from "@/ui/icons";

function listBodyOutputs(items: readonly ColumnItem[]): Scope["outputs"] {
	return items.flatMap((item) => [
		{ id: item.id, type: item.gives },
		...(item.kind === "step"
			? []
			: listBodyOutputs(item.blocks.flatMap((block) => block.items))),
	]);
}

/** A call opened in place: its function's name, parameters, steps and result, shared by every call. */
export function FunctionFrame({
	item,
	place,
}: {
	item: ColumnStep;
	place: PassPlace;
}) {
	const { t } = useLingui();
	const { form, edit, check } = useEditor();
	const [refused, setRefused] = useState<string>();
	const isAsked = useEditorStore(
		(state) => state.namingFunction === item.calls,
	);
	const held = readFunctions(form).find((fn) => fn.id === item.calls);
	if (held === undefined || item.body === undefined) return null;
	const uses = countUses(form, held.id);
	const index = readFunctions(form).indexOf(held);
	const location = check.refusal?.location ?? "";
	const checkRefusal =
		check.refusal?.step_id == null &&
		(location === `functions.${index}` ||
			location.startsWith(`functions.${index}.`))
			? check.refusal?.message
			: undefined;
	const change = (
		next: Parameters<typeof changeFunction>[2],
		coalesce?: string,
	) => edit((current) => changeFunction(current, held.id, next), coalesce);
	const bodyScope: Scope = {
		...buildFunctionScope(held),
		outputs: listBodyOutputs(item.body.items),
	};
	const result = readReference(held.result);
	const glue = (text: string) => (
		<span className="text-xs text-foreground-faint">{text}</span>
	);
	return (
		<div className="group/function ms-4 mt-1.5 w-full max-w-5xl min-w-0 rounded-2xl border border-dashed border-brand/50 bg-card/55 px-3.5 pb-3 animate-in fade-in-0 slide-in-from-top-1 duration-200 motion-reduce:animate-none">
			<div className="flex flex-wrap items-center gap-1.5 py-2">
				<FunctionSquareIcon className="size-4 text-brand" />
				{glue(t`Function`)}
				<InlineInput
					label={t`Function name`}
					text={held.name}
					isDeferred
					isAsked={isAsked}
					isCode
					className="font-semibold"
					onText={(typed) => {
						if (isAsked) useEditorStore.setState({ namingFunction: undefined });
						const name = typed.trim();
						if (name === held.name) return;
						if (!isFunctionName(name))
							return setRefused(
								t`A function's name is lower-case words joined by hyphens, as raise-gas, and no Python keyword.`,
							);
						if (listTakenNames(form, held.id).has(name))
							return setRefused(
								t`The workflow, an input, a loop or another function already has the name ${name}.`,
							);
						setRefused(undefined);
						edit((current) => renameFunction(current, held.id, name));
					}}
				/>
				{glue(t`takes`)}
				{held.parameters.length === 0 && glue(t`nothing`)}
				{held.parameters.map((parameter, index) => (
					<span
						key={parameter.name}
						className="group/parameter inline-flex items-center gap-1 rounded-lg border border-border px-1 py-0.5"
					>
						<InlineInput
							label={t`Parameter name`}
							text={parameter.name}
							isCode
							isDeferred
							className="bg-transparent"
							onText={(name) => {
								if (name === parameter.name) return;
								if (name === "id")
									return setRefused(
										t`A parameter cannot be named id: every call already passes its own id.`,
									);
								if (!isParameterName(name))
									return setRefused(
										t`A parameter's name is lower-case words joined by underscores, as step_mw, and no Python keyword.`,
									);
								if (held.parameters.some((other) => other.name === name))
									return setRefused(
										t`The function already has a parameter ${name}.`,
									);
								setRefused(undefined);
								edit((current) =>
									renameParameter(current, held.id, parameter.name, name),
								);
							}}
						/>
						<Choice
							label={t`Type of ${parameter.name}`}
							shown={parameter.type}
							choices={PARAMETER_TYPES.map((type) => ({
								key: type,
								label: type,
								isCode: true,
								onSelect: () =>
									change((fn) => ({
										...fn,
										parameters: fn.parameters.map((other, at) =>
											at === index ? { name: other.name, type } : other,
										),
									})),
							}))}
						/>
						{parameter.type !== "Network" && (
							<ValueControl
								type={readParameterType(parameter.type)}
								value={parameter.default ?? undefined}
								scope={bodyScope}
								label={t`Default of ${parameter.name}`}
								placeholder={t`no default`}
								isFixed
								onChange={(value) =>
									change(
										(fn) => ({
											...fn,
											parameters: fn.parameters.map((other, at) =>
												at !== index
													? other
													: value === undefined
														? { name: other.name, type: other.type }
														: { ...other, default: value },
											),
										}),
										`${held.id}:default:${index}`,
									)
								}
							/>
						)}
						<button
							type="button"
							aria-label={t`Remove the parameter ${parameter.name}`}
							onClick={() =>
								edit((current) =>
									removeParameter(current, held.id, parameter.name),
								)
							}
							className={cn(
								"grid size-4 place-items-center rounded-sm text-foreground-faint opacity-0 group-focus-within/parameter:opacity-100 group-hover/parameter:opacity-100 hover:text-foreground",
								EDIT_ONLY,
							)}
						>
							<XIcon className="size-3" />
						</button>
					</span>
				))}
				<button
					type="button"
					onClick={() =>
						change((fn) => {
							const taken = new Set(fn.parameters.map((other) => other.name));
							let name = "value";
							for (let count = 2; taken.has(name); count += 1)
								name = `value_${count}`;
							// One with no default goes before those with one, as Python asks.
							const at = fn.parameters.findIndex(
								(other) => other.default !== undefined,
							);
							const parameters = [...fn.parameters];
							parameters.splice(at === -1 ? parameters.length : at, 0, {
								name,
								type: "float",
							});
							return { ...fn, parameters };
						})
					}
					className={cn(
						CHIP,
						EDIT_ONLY,
						"text-foreground-faint hover:bg-accent hover:text-foreground",
					)}
				>
					<PlusIcon className="size-3" />
					{t`parameter`}
				</button>
				{glue(t`· gives`)}
				{result !== undefined ? (
					<ReferenceChip
						reference={result}
						scope={bodyScope}
						label={t`What the function gives`}
						onPick={(next) =>
							change((fn) => ({ ...fn, result: buildReferenceValue(next) }))
						}
					/>
				) : (
					<ReferenceMenu
						scope={bodyScope}
						label={t`What the function gives`}
						onPick={(next) =>
							change((fn) => ({ ...fn, result: buildReferenceValue(next) }))
						}
						className={cn(
							CHIP,
							"border border-dashed border-border-strong text-foreground-faint hover:bg-accent",
						)}
					>
						{t`choose what it gives`}
					</ReferenceMenu>
				)}
			</div>
			{(refused ?? checkRefusal) !== undefined && (
				<p role="alert" className="mb-2 text-xs text-destructive">
					{refused ?? checkRefusal}
				</p>
			)}
			{uses > 1 && (
				<p className="mb-2 text-xs text-foreground-faint">
					{t`${plural(uses, {
						one: "Used in # place.",
						other: "Used in # places.",
					})} A change here changes each of them.`}
				</p>
			)}
			<CanvasBlock
				items={item.body.items}
				block={item.body.ref}
				takes={item.body.takes}
				place={enterCall(place, item.id)}
				emptyLabel={t`Add the first step of the function`}
			/>
		</div>
	);
}
