import type { WorkflowVariable } from "@tz-ps-composer/sdk/generated/model/workflowVariable";
import { useEffect, useState } from "react";
import { Button } from "#/ui/components/button";
import { Input } from "#/ui/components/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";

// The types a variable takes, as the fluent API spells them.
const TYPES = ["NetworkRef", "str", "int", "float", "bool"] as const;

const NEW_NAME = "new_variable";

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

function VariableRow({
	variable,
	onChange,
	onRemove,
}: {
	variable: WorkflowVariable;
	onChange: (variable: WorkflowVariable) => void;
	onRemove: () => void;
}) {
	return (
		<fieldset aria-label={variable.name} className="flex items-end gap-2">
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
					next !== null && onChange({ ...variable, type: next })
				}
			>
				<SelectTrigger aria-label={`${variable.name}, type`} size="sm">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{TYPES.map((type) => (
						<SelectItem key={type} value={type}>
							{type}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<Button variant="ghost" size="sm" onClick={onRemove}>
				Remove
			</Button>
		</fieldset>
	);
}

// A network variable names a framework, which a run reads to pin its network.
function buildVariable(held: readonly WorkflowVariable[]): WorkflowVariable {
	const taken = new Set(held.map((variable) => variable.name));
	let name = NEW_NAME;
	for (let count = 2; taken.has(name); count += 1) {
		name = `${NEW_NAME}_${count}`;
	}
	return { name, type: "float" };
}

export function listNetworkVariables(
	variables: readonly WorkflowVariable[],
): WorkflowVariable[] {
	return variables.filter((variable) => variable.type === "NetworkRef");
}
