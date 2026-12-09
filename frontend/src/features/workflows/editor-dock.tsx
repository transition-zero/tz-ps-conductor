import { useLingui } from "@lingui/react/macro";
import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { CodePane } from "@/features/workflows/code-pane";
import { OutputPane } from "@/features/workflows/output-pane";
import { RunsPane } from "@/features/workflows/runs-pane";
import { StepPane } from "@/features/workflows/step-pane";
import {
	DOCK_MIN_WIDTH,
	useDockWidth,
} from "@/features/workflows/use-dock-width";
import {
	type DockTab,
	useEditorStore,
} from "@/features/workflows/use-editor-store";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/ui/scroll-area";

const RESIZE_STEP = 24;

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
	const width = useDockWidth((state) => state.width);
	const setWidth = useDockWidth((state) => state.setWidth);
	const dock = useRef<HTMLElement>(null);
	const readWidth = () => dock.current?.getBoundingClientRect().width ?? 0;
	const drag = (event: PointerEvent<HTMLHRElement>) => {
		if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
		const rect = dock.current?.getBoundingClientRect();
		if (rect === undefined) return;
		const isRightToLeft =
			getComputedStyle(event.currentTarget).direction === "rtl";
		setWidth(
			isRightToLeft ? event.clientX - rect.left : rect.right - event.clientX,
		);
	};
	const nudge = (event: KeyboardEvent<HTMLHRElement>) => {
		const isRightToLeft =
			getComputedStyle(event.currentTarget).direction === "rtl";
		const wider = isRightToLeft ? "ArrowRight" : "ArrowLeft";
		const narrower = isRightToLeft ? "ArrowLeft" : "ArrowRight";
		if (event.key === wider) setWidth(readWidth() + RESIZE_STEP);
		else if (event.key === narrower) setWidth(readWidth() - RESIZE_STEP);
		else if (event.key === "Home") setWidth(undefined);
		else return;
		event.preventDefault();
	};
	return (
		<aside
			ref={dock}
			className={cn(
				"relative flex min-h-0 shrink-0 flex-col border-s bg-card",
				width === undefined && "w-100 max-xl:w-80",
			)}
			style={
				width === undefined
					? undefined
					: { width, minWidth: DOCK_MIN_WIDTH, maxWidth: "70vw" }
			}
			aria-label={t`Dock`}
		>
			<hr
				aria-orientation="vertical"
				aria-label={t`Resize the dock`}
				aria-valuenow={width ?? 0}
				tabIndex={0}
				className="absolute inset-y-0 start-0 z-10 m-0 h-auto w-2 border-0 -translate-x-1/2 cursor-col-resize touch-none outline-hidden after:absolute after:inset-y-0 after:start-1/2 after:w-0.5 after:-translate-x-1/2 hover:after:bg-brand focus-visible:after:bg-brand active:after:bg-brand rtl:translate-x-1/2"
				onPointerDown={(event) => {
					event.preventDefault();
					event.currentTarget.setPointerCapture(event.pointerId);
				}}
				onPointerMove={drag}
				onDoubleClick={() => setWidth(undefined)}
				onKeyDown={nudge}
			/>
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
