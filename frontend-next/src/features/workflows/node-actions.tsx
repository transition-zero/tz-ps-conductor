import { useLingui } from "@lingui/react/macro";
import {
	duplicateNode,
	type FrameKind,
	findNode,
	listIds,
	moveNode,
	removeNode,
	wrapIn,
} from "@/features/workflows/form";
import {
	inlineCall,
	isFunctionsEnabled,
	makeFunction,
	readCalledFunction,
} from "@/features/workflows/functions";
import { flattenColumn } from "@/features/workflows/layout";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useFolds } from "@/features/workflows/use-folds";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	CopyIcon,
	EllipsisIcon,
	FlagTriangleRightIcon,
	FunctionSquareIcon,
	GitBranchIcon,
	PanelBottomOpenIcon,
	Repeat2Icon,
	SkipForwardIcon,
	Trash2Icon,
	UnfoldVerticalIcon,
} from "@/ui/icons";

/** What a node offers on hover: run to it, run from it, its output, and the edits. */
export function NodeActions({
	id,
	stepKey,
	hasOutput,
	className,
}: {
	id: string;
	stepKey: string;
	hasOutput: boolean;
	className?: string;
}) {
	const { t } = useLingui();
	const { edit, form, startRun, shown, isReadOnly, column, draftKey } =
		useEditor();
	const isCall = readCalledFunction(form, findNode(form, id)) !== undefined;
	const selected = useEditorStore((state) => state.selectedId === id);
	const open = useEditorStore((state) => state.outputs[id]);
	const run = shown.run;
	const wrap = (kind: FrameKind) => {
		const result = wrapIn(form, id, kind);
		edit(() => result.form);
		useEditorStore.setState({ focusId: result.id, selectedId: result.id });
	};
	const remove = () => {
		const ids = listIds(form);
		const next = ids[ids.indexOf(id) + 1] ?? ids[ids.indexOf(id) - 1];
		edit((held) => removeNode(held, id));
		useEditorStore.setState({ focusId: next, selectedId: next });
	};
	if (isReadOnly && !hasOutput) return null;
	return (
		<div
			className={cn(
				"absolute z-10 flex items-center gap-0.5 rounded-lg bg-popover p-0.5 whitespace-nowrap shadow-menu transition-opacity duration-150 motion-reduce:transition-none",
				"invisible opacity-0 group-hover/node:visible group-hover/node:opacity-100 group-focus-within/node:visible group-focus-within/node:opacity-100 has-aria-expanded:visible has-aria-expanded:opacity-100",
				selected && "visible opacity-100",
				className,
			)}
		>
			{!isReadOnly && (
				<>
					<Button
						variant="ghost"
						size="xs"
						title={t`Save, then run the workflow as far as this step`}
						onClick={() => startRun({ upTo: stepKey })}
					>
						<FlagTriangleRightIcon />
						{t`Run to here`}
					</Button>
					<Button
						variant="ghost"
						size="xs"
						disabled={run === undefined || shown.isLive}
						title={t`Reuse what the shown run recorded above this step, and run from it`}
						onClick={() =>
							run !== undefined &&
							startRun({ fromStepKey: stepKey, fromRunId: run.id })
						}
					>
						<SkipForwardIcon />
						{t`Run from here`}
					</Button>
				</>
			)}
			{hasOutput && (
				<Button
					variant="ghost"
					size="xs"
					aria-pressed={open === true}
					onClick={() => {
						useEditorStore.setState((state) => ({
							outputs: {
								...state.outputs,
								[id]: !(state.outputs[id] ?? false),
							},
						}));
						useEditorStore.getState().select(id, "output");
					}}
				>
					<PanelBottomOpenIcon />
					{t`Output`}
				</Button>
			)}
			{!isReadOnly && (
				<DropdownMenu>
					<DropdownMenuTrigger
						aria-label={t`More for ${id}`}
						render={<Button variant="ghost" size="icon-xs" />}
					>
						<EllipsisIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent className="w-52">
						<DropdownMenuItem
							onClick={() => {
								const result = duplicateNode(form, id);
								edit(() => result.form);
								useEditorStore.setState({
									focusId: result.id,
									selectedId: result.id,
								});
							}}
						>
							<CopyIcon />
							{t`Duplicate`}
							<DropdownMenuShortcut>{"⌘D"}</DropdownMenuShortcut>
						</DropdownMenuItem>
						<DropdownMenuItem
							onClick={() => {
								edit((held) => moveNode(held, id, -1));
								useEditorStore.setState({ focusId: id });
							}}
						>
							<ArrowUpIcon />
							{t`Move up`}
							<DropdownMenuShortcut>{"⌥↑"}</DropdownMenuShortcut>
						</DropdownMenuItem>
						<DropdownMenuItem
							onClick={() => {
								edit((held) => moveNode(held, id, 1));
								useEditorStore.setState({ focusId: id });
							}}
						>
							<ArrowDownIcon />
							{t`Move down`}
							<DropdownMenuShortcut>{"⌥↓"}</DropdownMenuShortcut>
						</DropdownMenuItem>
						<DropdownMenuItem onClick={() => wrap("loop_until")}>
							<Repeat2Icon />
							{t`Wrap in a loop`}
						</DropdownMenuItem>
						<DropdownMenuItem onClick={() => wrap("condition")}>
							<GitBranchIcon />
							{t`Wrap in an If`}
						</DropdownMenuItem>
						{isFunctionsEnabled() && (
							<DropdownMenuItem
								onClick={() => {
									const item = flattenColumn(column).find(
										(held) => held.id === id,
									);
									if (item === undefined) return;
									const made = makeFunction(form, id, item.scope, item.takes);
									if (made === undefined) return;
									edit(() => made.form);
									useFolds
										.getState()
										.setFolded(draftKey, [`call:${made.callId}`], true);
									useEditorStore.setState({
										focusId: made.callId,
										selectedId: made.callId,
									});
								}}
							>
								<FunctionSquareIcon />
								{t`Make a function`}
							</DropdownMenuItem>
						)}
						{isCall && (
							<DropdownMenuItem
								onClick={() => edit((held) => inlineCall(held, id))}
							>
								<UnfoldVerticalIcon />
								{t`Inline this use`}
							</DropdownMenuItem>
						)}
						<DropdownMenuSeparator />
						<DropdownMenuItem variant="destructive" onClick={remove}>
							<Trash2Icon />
							{t`Delete`}
							<DropdownMenuShortcut>{"⌫"}</DropdownMenuShortcut>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</div>
	);
}
