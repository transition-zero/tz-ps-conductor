import { useSuspenseQuery } from "@tanstack/react-query";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import type { WorkflowVariableType } from "@tz-ps-conductor/sdk/generated/model/workflowVariableType";
import { getListFrameworksSuspenseQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useEffect, useState } from "react";
import { preselectFramework } from "#/features/networks/network-import";
import { Button } from "#/ui/components/button";
import { Input } from "#/ui/components/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { variableTypesQueryOptions } from "./variable-types";

const NEW_NAME = "new_variable";
// The class the server names for a variable that holds a network.
const NETWORK_TYPE = "NetworkRef";

interface VariableRowState {
	id: string;
	variable: WorkflowVariable;
}

function readRows(
	variables: readonly WorkflowVariable[],
	held: readonly VariableRowState[] = [],
): VariableRowState[] {
	return variables.map((variable, at) => ({
		id: held[at]?.id ?? `row-${at}`,
		variable,
	}));
}

function buildRowId(rows: readonly VariableRowState[]): string {
	const taken = new Set(rows.map((row) => row.id));
	for (let count = rows.length; ; count += 1) {
		const id = `row-${count}`;
		if (!taken.has(id)) {
			return id;
		}
	}
}

function holdsAll(
	rows: readonly VariableRowState[],
	variables: readonly WorkflowVariable[],
): boolean {
	return (
		rows.length === variables.length &&
		rows.every((row, at) => row.variable === variables[at])
	);
}

export function WorkflowVariablesPanel({
	variables,
	onChange,
}: {
	variables: readonly WorkflowVariable[];
	onChange: (variables: WorkflowVariable[]) => void;
}) {
	const { data } = useSuspenseQuery(variableTypesQueryOptions());
	const types = data.items;
	const installed = useSuspenseQuery(getListFrameworksSuspenseQueryOptions());
	const frameworks = installed.data.items.map((held) => held.name);
	// A row keeps its own identity, so a rename does not remount it and lose the focus.
	const [rows, setRows] = useState<VariableRowState[]>(() =>
		readRows(variables),
	);
	// The panel's own writes come back as the same variables, so a row that holds them all
	// stands; any other change, such as an Undo, writes each variable into its row.
	useEffect(() => {
		setRows((held) =>
			holdsAll(held, variables) ? held : readRows(variables, held),
		);
	}, [variables]);
	const change = (next: VariableRowState[]) => {
		setRows(next);
		onChange(next.map((row) => row.variable));
	};
	return (
		<fieldset aria-label="Variables" className="flex flex-col gap-2">
			{rows.map((row, index) => (
				<VariableRow
					key={row.id}
					types={types}
					frameworks={frameworks}
					variable={row.variable}
					onChange={(next) =>
						change(
							rows.map((held, at) =>
								at === index ? { ...held, variable: next } : held,
							),
						)
					}
					onRemove={() => change(rows.filter((_held, at) => at !== index))}
				/>
			))}
			<Button
				variant="outline"
				size="sm"
				className="self-start"
				onClick={() =>
					change([
						...rows,
						{
							id: buildRowId(rows),
							variable: buildVariable(rows.map((row) => row.variable)),
						},
					])
				}
			>
				Add a variable
			</Button>
		</fieldset>
	);
}

function labelOf(types: readonly WorkflowVariableType[], name: string): string {
	return types.find((type) => type.name === name)?.label ?? name;
}

function VariableRow({
	types,
	frameworks,
	variable,
	onChange,
	onRemove,
}: {
	types: readonly WorkflowVariableType[];
	frameworks: readonly string[];
	variable: WorkflowVariable;
	onChange: (variable: WorkflowVariable) => void;
	onRemove: () => void;
}) {
	return (
		// The panel is a narrow column, so the controls of a variable stack.
		<fieldset
			aria-label={variable.name}
			className="flex flex-col gap-1 rounded-md border p-2"
		>
			<Input
				aria-label={`${variable.name}, name`}
				value={variable.name}
				onChange={(event) =>
					onChange({ ...variable, name: event.target.value })
				}
			/>
			<Select
				value={variable.type}
				onValueChange={(next) =>
					next !== null && onChange(buildTyped(variable, next, frameworks))
				}
			>
				<SelectTrigger
					aria-label={`${variable.name}, type`}
					size="sm"
					className="w-full"
				>
					{/* The label is named here, not left to the value: Base UI shows the raw
					    value until its list has mounted, and the raw value is a class name. */}
					<SelectValue>{() => labelOf(types, variable.type)}</SelectValue>
				</SelectTrigger>
				<SelectContent>
					{types.map((type) => (
						<SelectItem key={type.name} value={type.name}>
							{type.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{variable.type === NETWORK_TYPE && (
				<Select
					value={variable.framework ?? ""}
					onValueChange={(next) =>
						next !== null && onChange({ ...variable, framework: next })
					}
				>
					<SelectTrigger
						aria-label={`${variable.name}, framework`}
						size="sm"
						className="w-full"
					>
						<SelectValue>{() => variable.framework ?? ""}</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{frameworks.map((name) => (
							<SelectItem key={name} value={name}>
								{name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			)}
			<Button variant="ghost" size="sm" className="self-end" onClick={onRemove}>
				Remove
			</Button>
		</fieldset>
	);
}

function buildVariable(held: readonly WorkflowVariable[]): WorkflowVariable {
	const taken = new Set(held.map((variable) => variable.name));
	let name = NEW_NAME;
	for (let count = 2; taken.has(name); count += 1) {
		name = `${NEW_NAME}_${count}`;
	}
	return { name, type: "float" };
}

/** A network variable carries the framework of the network it names, and the server
 * refuses one without it. Every other type carries none. */
function buildTyped(
	variable: WorkflowVariable,
	type: string,
	frameworks: readonly string[],
): WorkflowVariable {
	if (type !== NETWORK_TYPE) {
		const { framework: _dropped, ...rest } = variable;
		return { ...rest, type };
	}
	const framework = variable.framework ?? preselectFramework(frameworks);
	return framework === undefined
		? { ...variable, type }
		: { ...variable, type, framework };
}

export function listNetworkVariables(
	variables: readonly WorkflowVariable[],
): WorkflowVariable[] {
	return variables.filter((variable) => variable.type === "NetworkRef");
}
