import { useLingui } from "@lingui/react/macro";
import { CanvasBlock } from "@/features/workflows/canvas-block";
import { ROOT } from "@/features/workflows/form";
import { FunctionsStrip } from "@/features/workflows/functions-strip";
import { InputsStrip } from "@/features/workflows/inputs-strip";
import { TOP } from "@/features/workflows/statuses";
import { useEditor } from "@/features/workflows/use-editor";
import { WorkflowIcon } from "@/ui/icons";

/** The workflow as one column, top to bottom, laid out by the editor. */
export function WorkflowCanvas() {
	const { t } = useLingui();
	const { column } = useEditor();
	return (
		<div className="canvas-dots min-h-full px-6 pt-5 pb-32">
			<div
				role="tree"
				aria-label={t`Workflow steps`}
				className="flex flex-col items-start"
			>
				<InputsStrip />
				<FunctionsStrip />
				{column.length === 0 ? (
					<div className="mt-6 grid w-110 gap-3 rounded-2xl border border-dashed border-border-strong bg-card/70 p-6 animate-in fade-in-0 duration-300">
						<span className="grid size-9 place-items-center rounded-full bg-brand-soft text-brand">
							<WorkflowIcon className="size-4.5" />
						</span>
						<div className="grid gap-1">
							<b className="text-base">{t`Add your first step`}</b>
							<p className="text-sm text-foreground-secondary">
								{t`A workflow reads top to bottom. Most start by loading a network, then change it, solve it and save what they find.`}
							</p>
						</div>
						<CanvasBlock
							items={[]}
							block={ROOT}
							takes={undefined}
							place={TOP}
							emptyLabel={t`Choose a step`}
						/>
					</div>
				) : (
					<CanvasBlock
						items={column}
						block={ROOT}
						takes={undefined}
						place={TOP}
					/>
				)}
			</div>
		</div>
	);
}
