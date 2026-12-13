import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
} from "@/components/data-grid";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import {
	labelOfKey,
	pathOfKey,
	splitStepKey,
} from "@/features/workflows/run-keys";
import {
	useWorkflowNodeStatusLabels,
	type WorkflowNodeStatusLabel,
} from "@/features/workflows/use-workflow-node-status-labels";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";

interface StepRow {
	key: string;
	use: string;
	pass: string;
	label: WorkflowNodeStatusLabel;
}

const PLAIN = { sortable: false, suppressMovable: true };

function StepCell({ data }: DataGridCellProps<StepRow, unknown>) {
	return <span className="font-mono">{data?.use}</span>;
}

function StatusCell({ data }: DataGridCellProps<StepRow, unknown>) {
	if (data === undefined) return null;
	const { label } = data;
	return (
		<span className="inline-flex items-center gap-2">
			<RunStatusDot
				status={
					label.dot === "warning"
						? "running"
						: label.dot === "faint"
							? "cancelled"
							: label.dot
				}
				partly={label.dot === "warning"}
				variant={label.variant}
			/>
			{label.words}
		</span>
	);
}

/**
 * The steps a run has started, listed in the dock when its graph cannot be read, under
 * the server's reason. A loop's pass is left out; its steps name it. A step inside a
 * call is named by the calls around it.
 */
export function WorkflowRunSteps({ detail }: { detail: string }) {
	const { t, i18n } = useLingui();
	const { steps, isLive } = useWorkflowRunContext();
	const labels = useWorkflowNodeStatusLabels();
	const rows = useMemo(
		() =>
			[...steps.values()].flatMap((step): StepRow[] => {
				const { id, passes, isPass } = splitStepKey(step.step_key);
				if (isPass) return [];
				return [
					{
						key: step.step_key,
						use: labelOfKey(pathOfKey(step.step_key)),
						pass:
							passes.length === 0
								? "—"
								: passes
										.map((n) => i18n.number(n, { useGrouping: false }))
										.join(" / "),
						label: labels(
							{
								step_key: step.step_key,
								step_id: id,
								passes,
								status: step.status,
								detail: null,
							},
							step,
							isLive,
						),
					},
				];
			}),
		[steps, labels, isLive, i18n],
	);
	const columns = useMemo<DataGridColumn<StepRow>[]>(
		() => [
			{
				...PLAIN,
				colId: "step",
				headerName: t`Step`,
				initialFlex: 3,
				cellRenderer: StepCell,
			},
			{ ...PLAIN, field: "pass", headerName: t`Pass`, initialFlex: 2 },
			{
				...PLAIN,
				colId: "status",
				headerName: t`Status`,
				initialFlex: 4,
				cellRenderer: StatusCell,
			},
		],
		[t],
	);
	return (
		<div className="grid gap-3 p-4">
			<p className="text-sm">{detail}</p>
			<DataGrid
				aria-label={t`Steps of the run`}
				compact
				fitRows
				columns={columns}
				rows={rows}
				rowId={(row) => row.key}
			/>
		</div>
	);
}
