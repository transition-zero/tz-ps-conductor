import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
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

/** What a value may read where it sits: the inputs, each step above, and its loops. */
export function ReferenceMenu({
	scope,
	label,
	className,
	children,
	onPick,
	onClear,
}: {
	scope: Scope;
	label: string;
	className?: string;
	children: ReactNode;
	onPick: (reference: Reference) => void;
	onClear?: () => void;
}) {
	const { t } = useLingui();
	const { form } = useEditor();
	const outputs = scope.outputs.flatMap((output) => [
		{
			reference: {
				kind: "output",
				step: output.id,
				attributes: [],
			} as Reference,
			flow: readFlowType(output.type),
		},
		...(output.type.fields ?? []).map((field) => ({
			reference: {
				kind: "output",
				step: output.id,
				attributes: [field.name],
			} as Reference,
			flow: readFlowType(field.type),
		})),
	]);
	const innermost = scope.loops.at(-1);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger aria-label={label} className={className}>
				{children}
			</DropdownMenuTrigger>
			<DropdownMenuContent className="max-h-96 w-64 overflow-y-auto">
				{form.variables.length > 0 && (
					<DropdownMenuGroup>
						<DropdownMenuLabel className="text-xs text-foreground-faint">{t`Inputs`}</DropdownMenuLabel>
						{form.variables.map((variable) => (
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
