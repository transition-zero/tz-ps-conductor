import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { type ReactNode, useState } from "react";
import { FLOW_CLASSES } from "@/features/workflows/constants";
import type { Scope } from "@/features/workflows/layout";
import { readFlowType } from "@/features/workflows/steps";
import { useEditor } from "@/features/workflows/use-editor";
import { formatReference, type Reference } from "@/features/workflows/values";
import { cn } from "@/lib/utils";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";

const VARIABLE_KINDS: Record<string, WorkflowStepValueType["kind"]> = {
	NetworkRef: "network_ref",
	float: "number",
	int: "integer",
	bool: "boolean",
	str: "string",
};

const NUMBERS = new Set(["number", "integer"]);
const LISTS = new Set(["list", "tuple"]);

// A whole number fits a number; a value with no closed type fits anywhere.
function isFitting(
	type: WorkflowStepValueType | undefined,
	wants: WorkflowStepValueType,
) {
	if (type === undefined) return false;
	if (
		wants.kind === "unknown" ||
		wants.kind === "mapping" ||
		type.kind === "unknown"
	)
		return true;
	if (NUMBERS.has(wants.kind) && NUMBERS.has(type.kind)) return true;
	if (LISTS.has(wants.kind) && LISTS.has(type.kind)) return true;
	return type.kind === wants.kind;
}

/** What a value may read where it sits: the inputs, each step above, and its loops. */
export function ReferenceMenu({
	scope,
	label,
	className,
	children,
	onPick,
	onClear,
	wants,
}: {
	scope: Scope;
	// The type the value takes; only what fits is offered, until the person asks for all.
	wants?: WorkflowStepValueType;
	label: string;
	className?: string;
	children: ReactNode;
	onPick: (reference: Reference) => void;
	onClear?: () => void;
}) {
	const { t } = useLingui();
	const { form, isReadOnly } = useEditor();
	const [showsAll, setShowsAll] = useState(false);
	const fits = (type: WorkflowStepValueType | undefined) =>
		showsAll || wants === undefined || isFitting(type, wants);
	const allOutputs = scope.outputs.flatMap((output) => [
		{
			reference: {
				kind: "output",
				step: output.id,
				attributes: [],
			} as Reference,
			flow: readFlowType(output.type),
			type: output.type,
		},
		...(output.type.fields ?? []).map((field) => ({
			reference: {
				kind: "output",
				step: output.id,
				attributes: [field.name],
			} as Reference,
			flow: readFlowType(field.type),
			type: field.type,
		})),
	]);
	const outputs = allOutputs.filter(({ type }) => fits(type));
	const params = (scope.params ?? []).filter(({ type }) => fits(type));
	// A function's steps read its parameters, never the workflow's own inputs.
	const variables = (scope.params === undefined ? form.variables : []).filter(
		(variable) =>
			fits({
				kind: VARIABLE_KINDS[variable.type] ?? "unknown",
				is_optional: false,
			}),
	);
	const hidden =
		allOutputs.length -
		outputs.length +
		form.variables.length -
		variables.length;
	const innermost = scope.loops.at(-1);
	if (isReadOnly)
		return (
			<span className={cn(className, "pointer-events-none")}>{children}</span>
		);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger aria-label={label} className={className}>
				{children}
			</DropdownMenuTrigger>
			<DropdownMenuContent className="max-h-96 w-64 overflow-y-auto">
				{params.length > 0 && (
					<DropdownMenuGroup>
						<DropdownMenuLabel className="text-xs text-foreground-faint">{t`Parameters`}</DropdownMenuLabel>
						{params.map((param) => (
							<DropdownMenuItem
								key={param.name}
								onClick={() => onPick({ kind: "param", name: param.name })}
							>
								<span
									className={cn(
										"font-mono text-xs",
										FLOW_CLASSES[readFlowType(param.type)].text,
									)}
								>
									{param.name}
								</span>
								<span className="ms-auto text-xs text-foreground-faint">
									{param.type.kind}
								</span>
							</DropdownMenuItem>
						))}
					</DropdownMenuGroup>
				)}
				{variables.length > 0 && (
					<DropdownMenuGroup>
						<DropdownMenuLabel className="text-xs text-foreground-faint">{t`Inputs`}</DropdownMenuLabel>
						{variables.map((variable) => (
							<DropdownMenuItem
								key={variable.name}
								onClick={() => onPick({ kind: "var", name: variable.name })}
							>
								<span className="font-mono text-xs">{variable.name}</span>
								<span className="ms-auto text-xs text-foreground-faint">
									{variable.type}
								</span>
							</DropdownMenuItem>
						))}
					</DropdownMenuGroup>
				)}
				{outputs.length > 0 && (
					<DropdownMenuGroup>
						<DropdownMenuLabel className="text-xs text-foreground-faint">{t`Steps above`}</DropdownMenuLabel>
						{outputs.map(({ reference, flow }) => (
							<DropdownMenuItem
								key={formatReference(reference)}
								onClick={() => onPick(reference)}
							>
								<span
									className={cn("font-mono text-xs", FLOW_CLASSES[flow].text)}
								>
									{formatReference(reference)}
								</span>
							</DropdownMenuItem>
						))}
					</DropdownMenuGroup>
				)}
				{innermost !== undefined && (
					<DropdownMenuGroup>
						<DropdownMenuLabel className="text-xs text-foreground-faint">{t`This loop`}</DropdownMenuLabel>
						<DropdownMenuItem onClick={() => onPick({ kind: "loop_input" })}>
							{t`The pass's input`}
						</DropdownMenuItem>
						{innermost.kind === "for_each" && (
							<DropdownMenuItem onClick={() => onPick({ kind: "loop_item" })}>
								{t`The item of the pass`}
							</DropdownMenuItem>
						)}
						<DropdownMenuItem onClick={() => onPick({ kind: "pass_number" })}>
							{t`The pass number`}
						</DropdownMenuItem>
					</DropdownMenuGroup>
				)}
				{hidden > 0 && !showsAll && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							closeOnClick={false}
							onClick={() => setShowsAll(true)}
							className="text-xs text-foreground-faint"
						>
							{t`Show ${hidden} more that do not fit`}
						</DropdownMenuItem>
					</>
				)}
				{onClear !== undefined && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							onClick={onClear}
						>{t`Use a fixed value`}</DropdownMenuItem>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
