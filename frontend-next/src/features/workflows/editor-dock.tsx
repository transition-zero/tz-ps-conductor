import { useLingui } from "@lingui/react/macro";
import { CodePane } from "@/features/workflows/code-pane";
import { OutputPane } from "@/features/workflows/output-pane";
import { RunsPane } from "@/features/workflows/runs-pane";
import { StepPane } from "@/features/workflows/step-pane";
import {
	type DockTab,
	useEditorStore,
} from "@/features/workflows/use-editor-store";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/ui/scroll-area";

/** The right-hand dock: the selected step's output, its long tail, the code, and the runs. */
export function EditorDock() {
	const { t } = useLingui();
	const tab = useEditorStore((state) => state.dockTab);
	const tabs: { key: DockTab; label: string }[] = [
		{ key: "output", label: t`Output` },
		{ key: "step", label: t`Step` },
		{ key: "code", label: t`Code` },
		{ key: "runs", label: t`Runs` },
	];
	return (
		<aside
			className="flex min-h-0 w-100 shrink-0 flex-col border-s bg-card max-xl:w-80"
			aria-label={t`Dock`}
		>
			<div
				role="tablist"
				aria-label={t`Dock`}
				className="flex shrink-0 gap-0.5 border-b px-2.5 pt-2"
			>
				{tabs.map((held) => (
					<button
						key={held.key}
						type="button"
						role="tab"
						id={`dock-tab-${held.key}`}
						aria-selected={tab === held.key}
						aria-controls="dock-panel"
						onClick={() => useEditorStore.setState({ dockTab: held.key })}
						className={cn(
							"-mb-px border-b-2 border-transparent px-2.5 py-1.5 text-sm font-medium text-foreground-faint transition-colors hover:text-foreground",
							tab === held.key && "border-brand text-foreground",
						)}
					>
						{held.label}
					</button>
				))}
			</div>
			<ScrollArea className="min-h-0 flex-1">
				<div
					id="dock-panel"
					role="tabpanel"
					aria-labelledby={`dock-tab-${tab}`}
					className="px-3.5 py-3"
				>
					{tab === "output" && <OutputPane />}
					{tab === "step" && <StepPane />}
					{tab === "code" && <CodePane />}
					{tab === "runs" && <RunsPane />}
				</div>
			</ScrollArea>
		</aside>
	);
}
