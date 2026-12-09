import { useLingui } from "@lingui/react/macro";
import type { ExpressionMode } from "@tz-ps-conductor/sdk/expressions/syntax";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { CHIP, FLOW_CLASSES, PICK } from "@/features/workflows/constants";
import { ExpressionValue } from "@/features/workflows/expression-value";
import type { Scope } from "@/features/workflows/layout";
import { ReferenceMenu } from "@/features/workflows/reference-menu";
import { findField, readFlowType } from "@/features/workflows/steps";
import { useChangeWords } from "@/features/workflows/use-change-words";
import { useEditor, useIsReadOnly } from "@/features/workflows/use-editor";
import {
	buildReferenceValue,
	CHANGE_OPERATIONS,
	formatReference,
	formatValue,
	isValueObject,
	type Reference,
	readChange,
	readReference,
} from "@/features/workflows/values";
import { cn } from "@/lib/utils";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDownIcon, Link2Icon, PlusIcon, XIcon } from "@/ui/icons";

export interface ValueControlProps {
	type: WorkflowStepValueType;
	value: WorkflowValue | undefined;
	onChange: (value: WorkflowValue | undefined) => void;
	scope: Scope;
	label: string;
	isRefused?: boolean;
	placeholder?: string;
	// Opens the long tail of a value the sentence cannot hold.
	onOpenDetail?: () => void;
	// A value that may not read anything, as an input's default.
	isFixed?: boolean;
	// A text that is an expression in this mode, though its type says string.
	expressionMode?: ExpressionMode;
	// The server's refusal of the value, which an expression marks where it points.
	refusal?: string;
	// A network picked from the project becomes a network input, which a run pins.
	pinsNetwork?: boolean;
}

/** One value on the node: the control its type calls for, or a chip for what it reads. */
export function ValueControl(props: ValueControlProps) {
	const { t } = useLingui();
	const isReadOnly = useIsReadOnly();
	const { type, value, onChange, scope, label } = props;
	const reference = readReference(value);
	if (isReadOnly)
		return (
			<span
				className={cn(
					CHIP,
					"border border-border text-foreground-secondary",
					(reference !== undefined || type.kind === "expression") &&
						"font-mono",
				)}
			>
				{reference !== undefined
					? formatReference(reference)
					: value === undefined || value === null
						? (props.placeholder ?? "—")
						: formatValue(value)}
			</span>
		);
	if (reference !== undefined)
		return (
			<ReferenceChip
				reference={reference}
				wants={type}
				scope={scope}
				label={label}
				isRefused={props.isRefused}
				onPick={(next) => onChange(buildReferenceValue(next))}
				onClear={
					type.kind === "network" ? undefined : () => onChange(undefined)
				}
			/>
		);
	const control = <FixedControl {...props} />;
	if (type.kind === "network" || props.isFixed) return control;
	return (
		<span className="group/value inline-flex items-center">
			{control}
			<ReferenceMenu
				scope={scope}
				wants={type}
				label={t`Read ${label} from…`}
				onPick={(next) => onChange(buildReferenceValue(next))}
				className="grid h-4 w-0 place-items-center overflow-hidden rounded-sm text-foreground-faint opacity-0 transition-all duration-150 group-focus-within/value:ms-0.5 group-focus-within/value:w-4 group-focus-within/value:opacity-100 group-hover/value:ms-0.5 group-hover/value:w-4 group-hover/value:opacity-100 hover:text-foreground focus-visible:w-4 focus-visible:opacity-100 aria-expanded:w-4 aria-expanded:opacity-100 motion-reduce:transition-none"
			>
				<Link2Icon className="size-3" />
			</ReferenceMenu>
		</span>
	);
}

function readReferenceFlow(reference: Reference, scope: Scope) {
	if (reference.kind === "param")
		return readFlowType(
			scope.params?.find((held) => held.name === reference.name)?.type,
		);
	if (reference.kind !== "output")
		return reference.kind === "var" ? undefined : "neutral";
	const output = scope.outputs.find((held) => held.id === reference.step);
	const [field] = reference.attributes;
	return readFlowType(
		field === undefined ? output?.type : findField(output?.type, field),
	);
}

export function ReferenceChip({
	reference,
	wants,
	scope,
	label,
	isRefused,
	onPick,
	onClear,
}: {
	reference: Reference;
	wants?: WorkflowStepValueType;
	scope: Scope;
	label: string;
	isRefused?: boolean;
	onPick: (reference: Reference) => void;
	onClear?: () => void;
}) {
	const { t } = useLingui();
	const { form } = useEditor();
	const flow = readReferenceFlow(reference, scope);
	// A read of a step that was deleted, or that no longer comes before this one.
	const isGone =
		(reference.kind === "output" &&
			!scope.outputs.some((output) => output.id === reference.step)) ||
		(reference.kind === "var" &&
			!form.variables.some((held) => held.name === reference.name)) ||
		(reference.kind === "param" &&
			!scope.params?.some((held) => held.name === reference.name));
	return (
		<ReferenceMenu
			scope={scope}
			wants={wants}
			label={
				isGone
					? t`${label}: needs a new source; ${formatReference(reference)} is gone`
					: t`${label}: ${formatReference(reference)}`
			}
			onPick={onPick}
			onClear={onClear}
			className={cn(
				CHIP,
				"border bg-transparent font-mono hover:bg-accent",
				flow === undefined
					? "border-border-strong text-foreground"
					: [FLOW_CLASSES[flow].border, FLOW_CLASSES[flow].text],
				isRefused &&
					"underline decoration-destructive decoration-wavy underline-offset-3",
				isGone &&
					"border-dashed border-destructive text-destructive line-through",
			)}
		>
			{formatReference(reference)}
			{isGone && <span className="no-underline">{t`· needs a source`}</span>}
		</ReferenceMenu>
	);
}

function FixedControl({
	type,
	value,
	onChange,
	label,
	isRefused,
	placeholder,
	scope,
	onOpenDetail,
	expressionMode,
	refusal,
	pinsNetwork = false,
}: ValueControlProps) {
	const { t, i18n } = useLingui();
	const { form, networks, project, edit } = useEditor();
	if (type.kind === "expression" || (type.kind === "string" && expressionMode))
		return (
			<ExpressionValue
				text={typeof value === "string" ? value : ""}
				mode={expressionMode ?? "derived"}
				label={label}
				refusal={isRefused ? refusal : undefined}
				onText={(text) => onChange(text === "" ? undefined : text)}
			/>
		);
	switch (type.kind) {
		case "boolean":
			return (
				<button
					type="button"
					aria-label={label}
					aria-pressed={value === true}
					onClick={() => onChange(value !== true)}
					className={cn(PICK, isRefused && "ring-1 ring-destructive")}
				>
					{value === true ? t`yes` : t`no`}
				</button>
			);
		case "integer":
		case "number":
			return (
				<InlineInput
					label={label}
					text={typeof value === "number" ? String(value) : ""}
					placeholder={placeholder ?? i18n.number(0)}
					isRefused={isRefused}
					inputMode={type.kind === "integer" ? "numeric" : "decimal"}
					onText={(text) => {
						if (text.trim() === "") return onChange(undefined);
						const number = Number(text);
						if (Number.isFinite(number))
							onChange(type.kind === "integer" ? Math.trunc(number) : number);
					}}
				/>
			);
		case "string":
			return (
				<InlineInput
					label={label}
					text={typeof value === "string" ? value : ""}
					placeholder={placeholder ?? t`text`}
					isRefused={isRefused}
					onText={(text) => onChange(text === "" ? undefined : text)}
				/>
			);
		case "enum":
			return (
				<Choice
					label={label}
					shown={typeof value === "string" ? value : (placeholder ?? t`choose`)}
					isRefused={isRefused}
					choices={(type.allowed_values ?? []).map((choice) => ({
						key: choice,
						label: choice,
						onSelect: () => onChange(choice),
					}))}
				/>
			);
		case "network_ref": {
			const shown =
				isValueObject(value) && typeof value.name === "string"
					? formatValue(value)
					: (placeholder ?? t`choose a network`);
			return (
				<Choice
					label={label}
					shown={shown}
					isRefused={isRefused}
					choices={[
						...form.variables
							.filter((variable) => variable.type === "NetworkRef")
							.map((variable) => ({
								key: `var:${variable.name}`,
								label: variable.name,
								isCode: true,
								onSelect: () => onChange({ $var: variable.name }),
							})),
						...networks.map(({ name, framework }) => ({
							key: name,
							label: name,
							onSelect: () => {
								if (!pinsNetwork) return onChange({ project, name });
								// A run pins a network input's version when it starts; a network
								// named in place is read unpinned and refused, so it becomes an input.
								const held = form.variables.find(
									(variable) =>
										variable.type === "NetworkRef" &&
										isValueObject(variable.default) &&
										variable.default.name === name,
								);
								const variable = held?.name ?? nextInputName(form.variables);
								if (held === undefined)
									edit((current) => ({
										...current,
										variables: [
											...current.variables,
											{
												name: variable,
												type: "NetworkRef",
												framework,
												default: { project, name },
											},
										],
									}));
								onChange({ $var: variable });
							},
						})),
					]}
				/>
			);
		}
		case "bound_change":
			return (
				<ChangeControl
					label={label}
					value={value}
					onChange={onChange}
					isRefused={isRefused}
				/>
			);
		case "list":
		case "tuple":
			return (
				<ListChips
					label={label}
					items={Array.isArray(value) ? value : []}
					itemType={type.items?.[0]}
					onChange={(items) => onChange(items)}
				/>
			);
		case "network":
			return (
				<ReferenceMenu
					scope={scope}
					wants={type}
					label={t`Choose what ${label} reads`}
					onPick={(next) => onChange(buildReferenceValue(next))}
					className={cn(
						CHIP,
						"border border-dashed border-border-strong text-foreground-faint hover:bg-accent",
						isRefused && "border-destructive text-destructive",
					)}
				>
					{placeholder ?? t`choose a network`}
				</ReferenceMenu>
			);
		case "model":
			if (
				(type.fields ?? []).every((field) => FLAT_KINDS.has(field.type.kind))
			) {
				const held = isValueObject(value) ? value : {};
				return (
					<span className="inline-flex items-center gap-1.5">
						{(type.fields ?? []).map((field) => (
							<span key={field.name} className="inline-flex items-center gap-1">
								<span className="text-xs text-foreground-faint">
									{field.name.replaceAll("_", " ")}
								</span>
								<ValueControl
									type={field.type}
									value={(held[field.name] as WorkflowValue) ?? undefined}
									scope={scope}
									label={t`${label}, ${field.name}`}
									isFixed
									isRefused={isRefused}
									onChange={(next) => {
										const { [field.name]: _, ...rest } = held;
										onChange(
											next === undefined
												? rest
												: { ...rest, [field.name]: next },
										);
									}}
								/>
							</span>
						))}
					</span>
				);
			}
			return (
				<JsonChip
					label={label}
					value={value}
					isRefused={isRefused}
					onOpenDetail={onOpenDetail}
				/>
			);
		case "mapping":
			if (
				value === undefined ||
				value === null ||
				(isValueObject(value) &&
					readReference(value) === undefined &&
					Object.values(value).every(isScalar))
			)
				return (
					<MappingChips
						label={label}
						entries={isValueObject(value) ? value : {}}
						onChange={(next) =>
							onChange(Object.keys(next).length === 0 ? undefined : next)
						}
					/>
				);
			return (
				<JsonChip
					label={label}
					value={value}
					isRefused={isRefused}
					onOpenDetail={onOpenDetail}
				/>
			);
		default:
			return (
				<JsonChip
					label={label}
					value={value}
					isRefused={isRefused}
					onOpenDetail={onOpenDetail}
				/>
			);
	}
}

// A model of plain fields is a row of its own controls; anything else opens as JSON.
const FLAT_KINDS = new Set(["string", "number", "integer", "boolean", "enum"]);

function JsonChip({
	label,
	value,
	isRefused,
	onOpenDetail,
}: {
	label: string;
	value: WorkflowValue | undefined;
	isRefused?: boolean;
	onOpenDetail?: () => void;
}) {
	const { t } = useLingui();
	return (
		<button
			type="button"
			aria-label={t`Edit ${label}`}
			onClick={onOpenDetail}
			className={cn(PICK, "font-mono", isRefused && "ring-1 ring-destructive")}
		>
			{value === undefined || value === null ? "{ }" : "{…}"}
		</button>
	);
}

export function InlineInput({
	label,
	text,
	placeholder,
	isRefused,
	isCode,
	inputMode,
	onText,
	isDeferred,
	className,
	isAsked,
}: {
	label: string;
	text: string;
	placeholder?: string;
	isRefused?: boolean;
	isCode?: boolean;
	inputMode?: "numeric" | "decimal";
	onText: (text: string) => void;
	// Reports the text only when the field is left, as a rename does.
	isDeferred?: boolean;
	className?: string;
	// Takes the focus, its text selected, when it first draws: a name the user is asked for.
	isAsked?: boolean;
}) {
	const [draft, setDraft] = useState(text);
	const asked = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (isAsked) {
			asked.current?.focus();
			asked.current?.select();
		}
	}, [isAsked]);
	const [focused, setFocused] = useState(false);
	useEffect(() => {
		if (!focused) setDraft(text);
	}, [text, focused]);
	return (
		<input
			ref={asked}
			aria-label={label}
			aria-invalid={isRefused || undefined}
			value={draft}
			placeholder={placeholder}
			inputMode={inputMode}
			spellCheck={false}
			onFocus={() => setFocused(true)}
			onBlur={() => {
				setFocused(false);
				if (isDeferred && draft !== text) onText(draft);
				setDraft(text);
			}}
			onChange={(event) => {
				setDraft(event.target.value);
				if (!isDeferred) onText(event.target.value);
			}}
			onKeyDown={(event) => {
				if (event.key === "Enter" || event.key === "Escape")
					event.currentTarget.blur();
			}}
			className={cn(
				"h-5.5 max-w-md min-w-6 rounded-md bg-accent px-1.5 text-xs text-foreground outline-none field-sizing-content placeholder:text-foreground-faint hover:bg-secondary focus:bg-card focus:ring-2 focus:ring-ring/60",
				isCode && "font-mono",
				isRefused &&
					"underline decoration-destructive decoration-wavy underline-offset-3 ring-1 ring-destructive/60",
				className,
			)}
		/>
	);
}

export function Choice({
	label,
	shown,
	choices,
	isRefused,
	className,
}: {
	label: string;
	shown: ReactNode;
	choices: {
		key: string;
		label: string;
		isCode?: boolean;
		onSelect: () => void;
	}[];
	isRefused?: boolean;
	className?: string;
}) {
	const isReadOnly = useIsReadOnly();
	if (isReadOnly)
		return (
			<span
				className={cn(CHIP, "border border-border text-foreground-secondary")}
			>
				{shown}
			</span>
		);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				aria-label={label}
				className={cn(PICK, isRefused && "ring-1 ring-destructive", className)}
			>
				{shown}
				<ChevronDownIcon className="size-3 text-foreground-faint" />
			</DropdownMenuTrigger>
			<DropdownMenuContent className="max-h-80 min-w-40 overflow-y-auto">
				{choices.map((choice) => (
					<DropdownMenuItem key={choice.key} onClick={choice.onSelect}>
						<span
							className={cn("text-sm", choice.isCode && "font-mono text-xs")}
						>
							{choice.label}
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** A change of one value: set, add to or scale it, and by what. */
export function ChangeControl({
	label,
	value,
	onChange,
	isRefused,
}: {
	label: string;
	value: WorkflowValue | undefined;
	onChange: (value: WorkflowValue) => void;
	isRefused?: boolean;
}) {
	const { t, i18n } = useLingui();
	const words = useChangeWords();
	const change = readChange(value) ?? {
		operation: "$set" as const,
		operand: null,
	};
	return (
		<span className="inline-flex items-center gap-1">
			<Choice
				label={t`How ${label} changes`}
				shown={words[change.operation]}
				choices={CHANGE_OPERATIONS.map((operation) => ({
					key: operation,
					label: words[operation],
					onSelect: () => onChange({ [operation]: change.operand }),
				}))}
			/>
			<InlineInput
				label={t`${label}, by`}
				text={
					change.operand === null || change.operand === undefined
						? ""
						: String(change.operand)
				}
				placeholder={i18n.number(0)}
				inputMode="decimal"
				isRefused={isRefused}
				onText={(text) => {
					const number = Number(text);
					onChange({
						[change.operation]:
							text.trim() === ""
								? null
								: Number.isFinite(number)
									? number
									: text,
					});
				}}
			/>
		</span>
	);
}

/** A list as chips, each removable, with a field at the end to add one. */
export function ListChips({
	label,
	items,
	itemType,
	onChange,
}: {
	label: string;
	items: unknown[];
	itemType: WorkflowStepValueType | undefined;
	onChange: (items: WorkflowValue[]) => void;
}) {
	const { t } = useLingui();
	const [adding, setAdding] = useState("");
	const isNumber =
		itemType === undefined ||
		itemType.kind === "integer" ||
		itemType.kind === "number";
	const commit = () => {
		const text = adding.trim();
		if (text === "") return;
		const number = Number(text);
		onChange([
			...(items as WorkflowValue[]),
			isNumber && Number.isFinite(number) ? number : text,
		]);
		setAdding("");
	};
	return (
		<span className="inline-flex flex-wrap items-center gap-1">
			{keyItems(items).map(({ item, key, at }) => (
				<span key={key} className={cn(PICK, "group/item gap-0.5 pe-0.5")}>
					{formatValue(item)}
					<button
						type="button"
						aria-label={t`Remove ${formatValue(item)} from ${label}`}
						onClick={() =>
							onChange(
								(items as WorkflowValue[]).filter((_, held) => held !== at),
							)
						}
						className="grid size-4 place-items-center rounded-sm text-foreground-faint opacity-50 hover:bg-card hover:text-foreground group-hover/item:opacity-100"
					>
						<XIcon className="size-2.5" />
					</button>
				</span>
			))}
			<span className="inline-flex items-center gap-0.5 text-foreground-faint">
				<PlusIcon className="size-3" />
				<input
					aria-label={t`Add to ${label}`}
					value={adding}
					placeholder={t`add`}
					inputMode={isNumber ? "decimal" : undefined}
					onChange={(event) => setAdding(event.target.value)}
					onBlur={commit}
					onKeyDown={(event) => {
						if (event.key === "Enter" || event.key === ",") {
							event.preventDefault();
							commit();
						}
					}}
					className="h-5.5 w-10 min-w-10 rounded-md bg-transparent px-1 text-xs outline-none field-sizing-content placeholder:text-foreground-faint focus:bg-card focus:ring-2 focus:ring-ring/60"
				/>
			</span>
		</span>
	);
}

function isScalar(value: unknown): boolean {
	return ["string", "number", "boolean"].includes(typeof value);
}

function readScalar(text: string): string | number | boolean {
	if (text === "true" || text === "false") return text === "true";
	const number = Number(text);
	return text !== "" && Number.isFinite(number) ? number : text;
}

/** A mapping of plain values as `key = value` chips, with a field that takes `key=value`. */
export function MappingChips({
	label,
	entries,
	onChange,
}: {
	label: string;
	entries: Record<string, unknown>;
	onChange: (entries: Record<string, WorkflowValue>) => void;
}) {
	const { t } = useLingui();
	const [adding, setAdding] = useState("");
	const held = entries as Record<string, WorkflowValue>;
	const commit = () => {
		const [key, ...rest] = adding.split("=");
		const name = key?.trim() ?? "";
		if (name === "" || rest.length === 0) return;
		onChange({ ...held, [name]: readScalar(rest.join("=").trim()) });
		setAdding("");
	};
	return (
		<span className="inline-flex flex-wrap items-center gap-1">
			{Object.entries(held).map(([key, item]) => (
				<span
					key={key}
					className={cn(PICK, "group/item gap-1 pe-0.5 font-mono")}
				>
					<span className="text-foreground-secondary">{key}</span>
					{"="}
					<InlineInput
						label={t`${label}, ${key}`}
						text={formatValue(item)}
						isCode
						isDeferred
						onText={(text) => onChange({ ...held, [key]: readScalar(text) })}
						className="bg-transparent"
					/>
					<button
						type="button"
						aria-label={t`Remove ${key} from ${label}`}
						onClick={() => {
							const { [key]: _, ...rest } = held;
							onChange(rest);
						}}
						className="grid size-4 place-items-center rounded-sm text-foreground-faint opacity-50 hover:bg-card hover:text-foreground group-hover/item:opacity-100"
					>
						<XIcon className="size-2.5" />
					</button>
				</span>
			))}
			<span className="inline-flex items-center gap-0.5 text-foreground-faint">
				<PlusIcon className="size-3" />
				<input
					aria-label={t`Add to ${label}`}
					value={adding}
					placeholder={t`name=value`}
					spellCheck={false}
					onChange={(event) => setAdding(event.target.value)}
					onBlur={commit}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							event.preventDefault();
							commit();
						}
					}}
					className="h-5.5 w-20 min-w-20 rounded-md bg-transparent px-1 font-mono text-xs outline-none field-sizing-content placeholder:text-foreground-faint focus:bg-card focus:ring-2 focus:ring-ring/60"
				/>
			</span>
		</span>
	);
}

// A list may hold one value twice, so each copy is keyed by its value and its count.
function keyItems(items: readonly unknown[]) {
	const seen = new Map<string, number>();
	const keyed: { item: unknown; key: string; at: number }[] = [];
	for (const item of items) {
		const text = JSON.stringify(item);
		const count = seen.get(text) ?? 0;
		seen.set(text, count + 1);
		keyed.push({ item, key: `${text}#${count}`, at: keyed.length });
	}
	return keyed;
}

function nextInputName(variables: readonly { name: string }[]): string {
	const taken = new Set(variables.map((variable) => variable.name));
	let name = "base";
	for (let count = 2; taken.has(name); count += 1) name = `base_${count}`;
	return name;
}
