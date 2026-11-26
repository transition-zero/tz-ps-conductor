import { useQuery } from "@tanstack/react-query";
import type { PreviewTable } from "@tz-ps-conductor/sdk/generated/model/previewTable";
import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import type { WorkflowRunNodes } from "@tz-ps-conductor/sdk/generated/model/workflowRunNodes";
import { getGetWorkflowRunStepPreviewQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useEffect, useRef, useState } from "react";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { formatCount, plural } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { SaveStepOutputDialog } from "./save-step-output-dialog";
import { describeNodeStatus } from "./workflow-run-status";

const EXPIRED = "step-output-expired";

const NOT_FOUND = "step-preview-not-found";

const NOT_KEPT = "step-output-not-kept";

// A solve that ends infeasible writes an output, as a step that succeeds does.
const ENDS_WITH_AN_OUTPUT = ["succeeded", "infeasible"];

// Why a step has no preview, by the problem the read answers.
const NO_PREVIEW: Record<string, string> = {
	[EXPIRED]:
		"The outputs of this run are gone. They are kept for a week after they were last read; save an output to keep it.",
	[NOT_FOUND]:
		"This step answered nothing: it did not run in this run, or it failed.",
	[NOT_KEPT]:
		"Once a run ends, only a solve keeps its network. The preview is all that is left of this step.",
};

export function StepPreviewPanel({
	runId,
	stepKey,
	nodes,
}: {
	runId: string;
	stepKey: string | undefined;
	nodes: WorkflowRunNodes;
}) {
	return (
		<PageSection title="Output" className="min-h-0 overflow-auto">
			{stepKey === undefined ? (
				<p className="text-muted-foreground text-sm">
					Select a step to read the first rows of its output.
				</p>
			) : (
				<StepOutput runId={runId} stepKey={stepKey} nodes={nodes} />
			)}
		</PageSection>
	);
}

function StepOutput({
	runId,
	stepKey,
	nodes,
}: {
	runId: string;
	stepKey: string;
	nodes: WorkflowRunNodes;
}) {
	const read = useQuery(
		getGetWorkflowRunStepPreviewQueryOptions(runId, { step: stepKey }),
	);
	const status = nodes.nodes.find((each) => each.step_key === stepKey)?.status;
	const { isError, refetch } = read;
	const hasNoPreview = read.data === undefined;
	const runStep = `${runId}/${stepKey}`;
	const retriedRunStep = useRef<string | undefined>(undefined);
	// A step that had not started answers 404, and nothing invalidates this key when the
	// step ends, so the panel would hold that refusal beside a step that has an output.
	// One retry for each run and step: a refetch of a query that holds no data goes back
	// to pending, which clears `isError`, so an unguarded effect reads the next failure
	// as a fresh one and asks again without end.
	useEffect(() => {
		if (
			isError &&
			hasNoPreview &&
			status !== undefined &&
			ENDS_WITH_AN_OUTPUT.includes(status) &&
			retriedRunStep.current !== runStep
		) {
			retriedRunStep.current = runStep;
			void refetch();
		}
	}, [isError, hasNoPreview, status, refetch, runStep]);
	if (read.isPending) {
		return <Skeleton className="h-24 w-full" />;
	}
	// A refresh that fails keeps the data it read before. The preview stays, because
	// dropping it here unmounts the save dialog while it submits.
	if (read.data !== undefined) {
		return <Preview runId={runId} stepKey={stepKey} preview={read.data} />;
	}
	return <NoPreview error={read.error} stepKey={stepKey} nodes={nodes} />;
}

function NoPreview({
	error,
	stepKey,
	nodes,
}: {
	error: unknown;
	stepKey: string;
	nodes: WorkflowRunNodes;
}) {
	const problem = readProblem(error);
	const reason = problem && NO_PREVIEW[problemSlug(problem)];
	return (
		<div className="flex flex-col gap-2">
			<p className="font-medium text-sm">{stepKey}</p>
			<p className="text-muted-foreground text-sm">
				{reason ?? "The output of this step could not be read."}
			</p>
			<p className="text-muted-foreground text-sm">
				This step is {describeStatus(nodes, stepKey)}.
			</p>
		</div>
	);
}

function describeStatus(nodes: WorkflowRunNodes, stepKey: string): string {
	const node = nodes.nodes.find((each) => each.step_key === stepKey);
	// The words map, not the wire value: a reader sees "Not started", never "not_started".
	return node === undefined
		? "not in this run's workflow"
		: describeNodeStatus(node.status).text.toLowerCase();
}

function Preview({
	runId,
	stepKey,
	preview,
}: {
	runId: string;
	stepKey: string;
	preview: StepPreview;
}) {
	const [saving, setSaving] = useState(false);
	// Only a network can be saved, and a network's preview holds one table for each of its
	// component types, so an output with no table has none to save.
	const holdsNetwork = preview.tables.length > 0;
	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between gap-2">
				<p className="font-medium text-sm">{stepKey}</p>
				{holdsNetwork && (
					<Button variant="outline" size="sm" onClick={() => setSaving(true)}>
						Save output…
					</Button>
				)}
			</div>
			<PreviewValue preview={preview} />
			{preview.is_cut && (
				<p className="text-muted-foreground text-sm">
					This value is shortened.
				</p>
			)}
			{preview.tables.map((table) => (
				<PreviewTableView key={table.name} table={table} />
			))}
			<SaveStepOutputDialog
				runId={runId}
				stepKey={stepKey}
				open={saving}
				onOpenChange={setSaving}
			/>
		</div>
	);
}

function PreviewValue({ preview }: { preview: StepPreview }) {
	// A whole network has no plain value, so there is nothing to show above its tables.
	if (preview.value === null) {
		return null;
	}
	if (typeof preview.value !== "object") {
		return <Cells cells={[["value", preview.value]]} />;
	}
	if (Array.isArray(preview.value)) {
		return (
			<Cells cells={preview.value.map((held, at) => [String(at), held])} />
		);
	}
	return <Cells cells={Object.entries(preview.value)} />;
}

function Cells({ cells }: { cells: [string, unknown][] }) {
	return (
		<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
			{cells.map(([name, held]) => (
				<div key={name} className="contents">
					<dt className="text-muted-foreground">{name}</dt>
					<dd className="tabular-nums">{show(held)}</dd>
				</div>
			))}
		</dl>
	);
}

function show(held: unknown): string {
	if (held === null || held === undefined) {
		return "—";
	}
	return typeof held === "object" ? JSON.stringify(held) : String(held);
}

function PreviewTableView({ table }: { table: PreviewTable }) {
	return (
		<section aria-label={table.name} className="flex flex-col gap-1">
			<p className="text-sm">
				{table.name}{" "}
				<span className="text-muted-foreground">
					{formatCount(table.rows.length)} of {plural(table.row_count, "row")}
				</span>
			</p>
			<div className="overflow-x-auto">
				<table className="w-full text-sm">
					<thead>
						<tr>
							{table.columns.map((column) => (
								<th
									key={column}
									scope="col"
									className="pr-3 text-start font-medium"
								>
									{column}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{table.rows.map((row, at) => (
							// A preview row has no id of its own, and its order never changes.
							// biome-ignore lint/suspicious/noArrayIndexKey: a preview row has no id
							<tr key={at}>
								{row.map((cell, column) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: a cell has no id
									<td key={column} className="pr-3 tabular-nums">
										{show(cell)}
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</section>
	);
}
