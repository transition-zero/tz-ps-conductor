import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import { type DragEvent, useRef, useState } from "react";
import { FLOW_CLASSES } from "@/features/workflows/constants";
import { moveTo, type Place } from "@/features/workflows/form";
import { StepBrowser } from "@/features/workflows/step-browser";
import type { FlowType } from "@/features/workflows/steps";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { cn } from "@/lib/utils";
import { PlusIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

/** The wire between two nodes, with a + that adds a step there; at a block's foot, the + alone. */
export function AddGap({
	at,
	place,
	after,
	takes,
	wire,
	isEnd,
	emptyLabel,
}: {
	at: string;
	place: Place;
	after: string | undefined;
	takes: WorkflowStepValueType | undefined;
	wire: FlowType | undefined;
	isEnd: boolean;
	emptyLabel?: string;
}) {
	const { t } = useLingui();
	const open = useEditorStore((state) => state.browser?.at === at);
	const dragId = useEditorStore((state) => state.dragId);
	const { edit, isReadOnly } = useEditor();
	const [over, setOver] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const setOpen = (next: boolean) =>
		useEditorStore.setState({ browser: next ? { at, place } : undefined });
	const trigger = isEnd ? (
		<PopoverTrigger
			aria-label={t`Add a step`}
			className={cn(
				"ms-1.5 grid size-5.5 shrink-0 place-items-center rounded-full border border-dashed border-border-strong bg-card text-foreground-faint outline-none transition-colors hover:border-brand hover:text-brand focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-brand-soft",
				open && "border-brand text-brand",
			)}
		>
			<PlusIcon className="size-3.5" />
		</PopoverTrigger>
	) : (
		<PopoverTrigger
			aria-label={t`Add a step here`}
			className={cn(
				"absolute start-1.5 top-1/2 grid size-5.5 -translate-y-1/2 place-items-center rounded-full border border-border-strong bg-card text-foreground-faint opacity-0 shadow-xs outline-none transition duration-150 group-hover/gap:opacity-100 hover:scale-110 hover:border-brand hover:text-brand focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-brand-soft motion-reduce:transition-none",
				open && "border-brand text-brand opacity-100",
			)}
		>
			<PlusIcon className="size-3.5" />
		</PopoverTrigger>
	);
	const dropProps = {
		onDragOver: (event: DragEvent) => {
			if (dragId === undefined) return;
			event.preventDefault();
			event.dataTransfer.dropEffect = "move";
			setOver(true);
		},
		onDragLeave: () => setOver(false),
		onDrop: (event: DragEvent) => {
			event.preventDefault();
			setOver(false);
			if (dragId === undefined) return;
			edit((form) => moveTo(form, dragId, place));
			useEditorStore.setState({
				dragId: undefined,
				focusId: dragId,
				selectedId: dragId,
			});
		},
	};
	if (isReadOnly)
		return isEnd ? null : (
			<div className="h-5 w-40">
				<div
					className={cn(
						"ms-4 h-full w-0.5",
						FLOW_CLASSES[wire ?? "neutral"].wire,
					)}
				/>
			</div>
		);
	const dropMark = over && (
		<div className="ms-1.5 h-1.5 w-40 rounded-full bg-brand animate-in fade-in-0" />
	);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			{isEnd ? (
				<div className="flex flex-col items-start" {...dropProps}>
					{wire !== undefined && (
						<div className="ms-4 h-3 w-0.5 bg-border-strong" />
					)}
					{dropMark}
					<div className="flex items-center gap-2">
						{trigger}
						{emptyLabel !== undefined && (
							<span className="text-sm text-foreground-faint">
								{emptyLabel}
							</span>
						)}
					</div>
				</div>
			) : (
				<div className="group/gap relative h-5 w-40" {...dropProps}>
					{over && (
						<div className="absolute start-1.5 top-1/2 h-1.5 w-40 -translate-y-1/2 rounded-full bg-brand" />
					)}
					<div
						className={cn(
							"ms-4 h-full w-0.5 transition-colors",
							FLOW_CLASSES[wire ?? "neutral"].wire,
						)}
					/>
					{trigger}
				</div>
			)}
			<PopoverContent
				align="start"
				side="bottom"
				initialFocus={input}
				className="w-180 gap-0 overflow-hidden p-0"
			>
				{open && (
					<StepBrowser
						place={place}
						after={after}
						takes={takes}
						inputRef={input}
						onDone={() => setOpen(false)}
					/>
				)}
			</PopoverContent>
		</Popover>
	);
}
