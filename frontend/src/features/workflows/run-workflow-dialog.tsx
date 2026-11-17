import type { WorkflowRun } from "@tz-ps-composer/sdk/generated/model/workflowRun";
import type { WorkflowVariable } from "@tz-ps-composer/sdk/generated/model/workflowVariable";
import { useCreateWorkflowRun } from "@tz-ps-composer/sdk/generated/workflow-runs/workflow-runs";
import { useState } from "react";
import { readProblem } from "#/features/forms/problem";
import { isWorkflowRunInFlight } from "#/features/workflow-runs/workflow-run-status";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Input } from "#/ui/components/input";
import { Label } from "#/ui/components/label";

const NO_VARIABLE = "This workflow takes no value.";

export function RunWorkflowDialog({
	project,
	name,
	variables,
	stepKeys,
	earlierRun,
	open,
	onOpenChange,
	onStarted,
}: {
	project: string;
	name: string;
	variables: readonly WorkflowVariable[];
	// The keys a run may stop after or start from, newest graph first; empty while the
	// workflow holds no step the editor can name.
	stepKeys: readonly string[];
	// The run the editor shows. A run that it can start from must have ended, so a run in
	// flight offers no start from a step.
	earlierRun?: WorkflowRun;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onStarted: (run: WorkflowRun) => void;
}) {
	const start = useCreateWorkflowRun();
	const [values, setValues] = useState<Record<string, string>>({});
	const [upTo, setUpTo] = useState<string>("");
	const [fromStepKey, setFromStepKey] = useState<string>("");
	const canStartFromAStep =
		earlierRun !== undefined && !isWorkflowRunInFlight(earlierRun);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Run {name}</DialogTitle>
					<DialogDescription>
						Each value the workflow takes. A value left out takes the workflow's
						own default.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					{variables.length === 0 ? (
						<p className="text-muted-foreground text-sm">{NO_VARIABLE}</p>
					) : (
						variables.map((variable) => (
							<VariableField
								key={variable.name}
								variable={variable}
								value={values[variable.name] ?? ""}
								onChange={(next) =>
									setValues((held) => ({ ...held, [variable.name]: next }))
								}
							/>
						))
					)}
					{stepKeys.length > 0 && (
						<StopAfterField
							stepKeys={stepKeys}
							value={upTo}
							onChange={setUpTo}
						/>
					)}
					{stepKeys.length > 0 && canStartFromAStep && (
						<StartFromField
							stepKeys={stepKeys}
							value={fromStepKey}
							onChange={setFromStepKey}
						/>
					)}
					{start.isError && (
						<Alert variant="destructive">
							<AlertDescription>
								{readRefusal(start.error)}
								{fromStepKey !== "" && ` The run starts from ${fromStepKey}.`}
							</AlertDescription>
						</Alert>
					)}
				</div>
				<DialogFooter>
					<DialogClose render={<Button variant="outline">Cancel</Button>} />
					<Button
						disabled={start.isPending}
						onClick={() => {
							start
								.mutateAsync({
									project,
									name,
									data: {
										values: readValues(variables, values),
										up_to: upTo === "" ? null : upTo,
										from_run_id: readStart(earlierRun, fromStepKey),
										from_step_key: fromStepKey === "" ? null : fromStepKey,
									},
								})
								.then(onStarted)
								.catch(() => undefined);
						}}
					>
						Run
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function VariableField({
	variable,
	value,
	onChange,
}: {
	variable: WorkflowVariable;
	value: string;
	onChange: (value: string) => void;
}) {
	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor={`run-${variable.name}`}>{variable.name}</Label>
			<Input
				id={`run-${variable.name}`}
				value={value}
				onChange={(event) => onChange(event.target.value)}
			/>
		</div>
	);
}

function StopAfterField({
	stepKeys,
	value,
	onChange,
}: {
	stepKeys: readonly string[];
	value: string;
	onChange: (value: string) => void;
}) {
	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor="run-up-to">Stop after</Label>
			<select
				id="run-up-to"
				className="h-8 rounded-md border bg-background px-2 text-sm"
				value={value}
				onChange={(event) => onChange(event.target.value)}
			>
				<option value="">The whole workflow</option>
				{stepKeys.map((key) => (
					<option key={key} value={key}>
						{key}
					</option>
				))}
			</select>
		</div>
	);
}

function StartFromField({
	stepKeys,
	value,
	onChange,
}: {
	stepKeys: readonly string[];
	value: string;
	onChange: (value: string) => void;
}) {
	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor="run-from-step">Start from</Label>
			<select
				id="run-from-step"
				className="h-8 rounded-md border bg-background px-2 text-sm"
				value={value}
				onChange={(event) => onChange(event.target.value)}
			>
				<option value="">The first step</option>
				{stepKeys.map((key) => (
					<option key={key} value={key}>
						{key}
					</option>
				))}
			</select>
		</div>
	);
}

/** The two fields go together or not at all, which the server refuses with 422, so the
 * run the editor shows names the start only once a step is picked. */
function readStart(
	earlierRun: WorkflowRun | undefined,
	fromStepKey: string,
): string | null {
	if (fromStepKey === "" || earlierRun === undefined) {
		return null;
	}
	return earlierRun.id;
}

/** A value a modeller typed is JSON where it parses, and the text itself otherwise, so a
 * number reaches the run as a number and a name as a name. */
function readValues(
	variables: readonly WorkflowVariable[],
	typed: Record<string, string>,
): Record<string, unknown> {
	const given: Record<string, unknown> = {};
	for (const variable of variables) {
		const held = typed[variable.name];
		if (held !== undefined && held !== "") {
			given[variable.name] = readValue(held);
		}
	}
	return given;
}

function readValue(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

function readRefusal(error: unknown): string {
	return readProblem(error)?.detail ?? "The run could not start.";
}
