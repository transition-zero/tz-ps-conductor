import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { useListNetworks } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useCreateWorkflowRun } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useRef, useState } from "react";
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";

const NO_VARIABLE = "This workflow takes no value.";
const UNSAVED =
	"A run takes the saved workflow, not the draft on screen. Save the workflow to run the changes you made.";
// The class the server names for a variable that holds a network.
const NETWORK_TYPE = "NetworkRef";
const NO_NETWORK = "This project stores no network of that framework.";
const READING = "Reading the project's networks.";

interface StartFrom {
	runId: string;
	stepKey: string;
}

interface Refusal {
	text: string;
	// The sentence the server gave for each value it refused, by the variable's name.
	byVariable?: Readonly<Record<string, string>>;
	// The step the refused run was to start from, not the one the dialog now holds.
	stepKey?: string;
}

export function RunWorkflowDialog({
	project,
	name,
	variables,
	isDraftChanged,
	stepKeys,
	earlierRun,
	open,
	onOpenChange,
	onStarted,
}: {
	project: string;
	name: string;
	// The variables of the saved workflow, which is the one a run runs.
	variables: readonly WorkflowVariable[];
	// True while the editor holds changes the project does not store.
	isDraftChanged: boolean;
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
	const [refusal, setRefusal] = useState<Refusal | undefined>(undefined);
	// Each submission takes a number, and a refusal of an older one is dropped: an answer
	// in flight would otherwise come back after an edit cleared the message.
	const submission = useRef(0);
	const canStartFromAStep =
		earlierRun !== undefined && !isWorkflowRunInFlight(earlierRun);
	// A save changes the steps under a pick the modeller made before it, and a key the
	// workflow no longer holds is one the server refuses.
	const stopAfter = offered(stepKeys, upTo);
	const startFromStep = offered(stepKeys, fromStepKey);
	// One value answers both fields, which the server refuses apart, and a start the
	// dialog does not offer is no start at all.
	const startFrom: StartFrom | undefined =
		canStartFromAStep && startFromStep !== ""
			? { runId: earlierRun.id, stepKey: startFromStep }
			: undefined;
	const forget = () => {
		submission.current += 1;
		setRefusal(undefined);
	};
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
					{isDraftChanged && (
						<p className="text-muted-foreground text-sm">{UNSAVED}</p>
					)}
					{variables.length === 0 ? (
						<p className="text-muted-foreground text-sm">{NO_VARIABLE}</p>
					) : (
						variables.map((variable) => (
							<VariableField
								key={variable.name}
								refusal={refusal?.byVariable?.[variable.name]}
								project={project}
								variable={variable}
								value={values[variable.name] ?? ""}
								onChange={(next) => {
									forget();
									setValues((held) => ({ ...held, [variable.name]: next }));
								}}
							/>
						))
					)}
					{stepKeys.length > 0 && (
						<StopAfterField
							stepKeys={stepKeys}
							value={stopAfter}
							onChange={(next) => {
								forget();
								setUpTo(next);
							}}
						/>
					)}
					{stepKeys.length > 0 && canStartFromAStep && (
						<StartFromField
							stepKeys={stepKeys}
							value={startFromStep}
							onChange={(next) => {
								forget();
								setFromStepKey(next);
							}}
						/>
					)}
					{refusal !== undefined && (
						<Alert variant="destructive">
							<AlertDescription>
								{refusal.text}
								{refusal.stepKey !== undefined &&
									` The run starts from ${refusal.stepKey}.`}
							</AlertDescription>
						</Alert>
					)}
				</div>
				<DialogFooter>
					<DialogClose render={<Button variant="outline">Cancel</Button>} />
					<Button
						disabled={start.isPending}
						onClick={() => {
							forget();
							const mine = submission.current;
							start
								.mutateAsync({
									project,
									name,
									data: {
										values: readValues(variables, values),
										up_to: stopAfter === "" ? null : stopAfter,
										from_run_id: startFrom?.runId ?? null,
										from_step_key: startFrom?.stepKey ?? null,
									},
								})
								.then(onStarted)
								.catch((refused: unknown) => {
									if (submission.current !== mine) {
										return;
									}
									setRefusal({
										text: readRefusal(refused),
										byVariable: readValueRefusals(refused),
										stepKey: startFrom?.stepKey,
									});
								});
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
	project,
	variable,
	value,
	refusal,
	onChange,
}: {
	project: string;
	variable: WorkflowVariable;
	value: string;
	// The sentence the server gave for this value, shown under its control.
	refusal: string | undefined;
	onChange: (value: string) => void;
}) {
	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor={`run-${variable.name}`}>{variable.name}</Label>
			{variable.type === NETWORK_TYPE ? (
				<NetworkControl
					project={project}
					variable={variable}
					value={value}
					onChange={onChange}
				/>
			) : (
				<Input
					id={`run-${variable.name}`}
					value={value}
					aria-invalid={refusal !== undefined}
					onChange={(event) => onChange(event.target.value)}
				/>
			)}
			{refusal !== undefined && (
				<p className="text-destructive text-sm">{refusal}</p>
			)}
		</div>
	);
}

/** The run pins the network's current version when it starts, so the modeller picks the
 * network alone. The value is the reference as JSON, which the dialog reads back. */
function NetworkControl({
	project,
	variable,
	value,
	onChange,
}: {
	project: string;
	variable: WorkflowVariable;
	value: string;
	onChange: (value: string) => void;
}) {
	const { data, isPending } = useListNetworks(project);
	// A framework names itself for a person, as `PyPSA`, and a network keeps the name
	// normalised, so the two match only without their case.
	const held = (data?.items ?? []).filter(
		(network) =>
			variable.framework == null ||
			isSameFramework(network.framework, variable.framework),
	);
	if (isPending) {
		return <p className="text-muted-foreground text-sm">{READING}</p>;
	}
	if (held.length === 0) {
		return <p className="text-muted-foreground text-sm">{NO_NETWORK}</p>;
	}
	return (
		<Select
			value={readNetworkName(value)}
			onValueChange={(next) =>
				next !== null &&
				onChange(JSON.stringify({ project, name: next, version_id: null }))
			}
		>
			<SelectTrigger
				id={`run-${variable.name}`}
				aria-label={`${variable.name}, network`}
				size="sm"
				className="w-full"
			>
				<SelectValue>{() => readNetworkName(value)}</SelectValue>
			</SelectTrigger>
			<SelectContent>
				{held.map((network) => (
					<SelectItem key={network.name} value={network.name}>
						{network.name}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function isSameFramework(held: string, named: string): boolean {
	return held.toLowerCase() === named.toLowerCase();
}

function readNetworkName(value: string): string {
	try {
		return (JSON.parse(value) as { name?: string }).name ?? "";
	} catch {
		return "";
	}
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

/** The pick, or none when the workflow no longer holds the step it names. */
function offered(stepKeys: readonly string[], picked: string): string {
	return stepKeys.includes(picked) ? picked : "";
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

const VALUE_LOCATION = "body.values.";

/** The sentence the server gave for each value it refused. The detail counts them, and
 * the modeller needs the one that belongs to the field in front of them. */
function readValueRefusals(error: unknown): Record<string, string> {
	const found: Record<string, string> = {};
	for (const held of readProblem(error)?.errors ?? []) {
		if (held.location.startsWith(VALUE_LOCATION)) {
			found[held.location.slice(VALUE_LOCATION.length)] = held.message;
		}
	}
	return found;
}
