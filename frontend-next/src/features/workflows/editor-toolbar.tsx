import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { listFrameIds } from "@/features/workflows/form";
import { findPassPlace } from "@/features/workflows/place";
import { ShortcutsHelp } from "@/features/workflows/shortcuts-help";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useFolds } from "@/features/workflows/use-folds";
import { useWorkflowDraft } from "@/features/workflows/use-workflow-draft";
import { WorkflowHistory } from "@/features/workflows/workflow-history";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	CheckIcon,
	ChevronDownIcon,
	ChevronsDownUpIcon,
	ChevronsUpDownIcon,
	CircleAlertIcon,
	LoaderCircleIcon,
	PlayIcon,
	Redo2Icon,
	SquareIcon,
	Undo2Icon,
} from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

/** The editor's bar: the draft's state, undo and redo, the check, Save, and Save and run. */
export function EditorToolbar({
	onSave,
	isSaving,
	onCancel,
	isCancelling,
}: {
	onSave: () => void;
	isSaving: boolean;
	onCancel: () => void;
	isCancelling: boolean;
}) {
	const { t } = useLingui();
	const editor = useEditor();
	const {
		name,
		stored,
		isDirty,
		check,
		shown,
		startRun,
		isStarting,
		column,
		isReadOnly,
	} = editor;
	const draft = useWorkflowDraft((state) => state.drafts[editor.draftKey]);
	const selectedId = useEditorStore((state) => state.selectedId);
	const selectedKey = useEditorStore((state) => state.selectedKey);
	const picked = useEditorStore((state) => state.passes);
	const live = shown.liveRun;
	const edits = draft?.edits ?? 0;
	const refusal = check.refusal ?? undefined;
	const selected =
		selectedId === undefined
			? undefined
			: findPassPlace(
					column,
					selectedId,
					shown.nodes,
					picked,
					undefined,
					selectedKey,
				);
	const isNew = stored === undefined;
	const frameIds = listFrameIds(editor.form);
	const folded = useFolds((state) => state.folds[editor.draftKey]);
	const isAllFolded =
		frameIds.length > 0 && frameIds.every((id) => folded?.includes(id));
	return (
		<div className="flex h-12 shrink-0 items-center gap-2 border-b bg-card px-3.5">
			<h1 className="truncate text-sm font-semibold">{name}</h1>
			{stored !== undefined && (
				<Popover>
					<PopoverTrigger
						aria-label={t`History`}
						title={t`History`}
						render={
							<Badge variant="secondary" render={<button type="button" />} />
						}
						className="cursor-pointer hover:bg-accent"
					>
						{`v${stored.version.version_number}`}
						<ChevronDownIcon />
					</PopoverTrigger>
					<PopoverContent align="start" className="w-110 gap-1 p-2">
						<b className="px-1 text-sm">{t`History`}</b>
						<WorkflowHistory
							project={editor.project}
							name={name}
							currentVersionId={stored.version.version_id}
						/>
					</PopoverContent>
				</Popover>
			)}
			{(isDirty || isNew) && (
				<Badge className="bg-brand-soft text-brand animate-in fade-in-0 zoom-in-95 duration-150">
					{isNew
						? t`New · not saved`
						: t`Draft · ${plural(Math.abs(edits), { one: "# edit", other: "# edits" })}`}
				</Badge>
			)}
			<span className="grow" />
			<Button
				variant="ghost"
				size="sm"
				disabled={isReadOnly || (draft?.past.length ?? 0) === 0}
				onClick={() => useWorkflowDraft.getState().undo(editor.draftKey)}
				title={t`Undo (⌘Z)`}
			>
				<Undo2Icon />
				<span className="max-xl:sr-only">{t`Undo`}</span>
			</Button>
			<Button
				variant="ghost"
				size="sm"
				disabled={isReadOnly || (draft?.future.length ?? 0) === 0}
				onClick={() => useWorkflowDraft.getState().redo(editor.draftKey)}
				title={t`Redo (⇧⌘Z)`}
			>
				<Redo2Icon />
				<span className="max-xl:sr-only">{t`Redo`}</span>
			</Button>
			{frameIds.length > 0 && (
				<Button
					variant="ghost"
					size="sm"
					onClick={() =>
						useFolds
							.getState()
							.setFolded(editor.draftKey, frameIds, !isAllFolded)
					}
					title={isAllFolded ? t`Expand all` : t`Collapse all`}
				>
					{isAllFolded ? <ChevronsUpDownIcon /> : <ChevronsDownUpIcon />}
					<span className="max-xl:sr-only">
						{isAllFolded ? t`Expand all` : t`Collapse all`}
					</span>
				</Button>
			)}
			<ShortcutsHelp />
			<ProblemsBadge />
			{live !== undefined ? (
				<Button
					variant="outline"
					size="sm"
					disabled={isCancelling || live.is_cancel_requested}
					onClick={onCancel}
				>
					<SquareIcon />
					{live.is_cancel_requested ? t`Cancelling…` : t`Cancel run`}
				</Button>
			) : (
				<Button
					variant="outline"
					size="sm"
					disabled={
						isReadOnly ||
						(!isDirty && !isNew) ||
						refusal !== undefined ||
						isSaving
					}
					onClick={onSave}
				>
					{isSaving && <LoaderCircleIcon className="animate-spin" />}
					{t`Save`}
				</Button>
			)}
			<div className="flex">
				<Button
					size="sm"
					className="rounded-e-none"
					disabled={
						isReadOnly ||
						live !== undefined ||
						refusal !== undefined ||
						isStarting
					}
					onClick={() => startRun({})}
					title={
						refusal !== undefined
							? t`Fix the problem first: ${refusal.message}`
							: t`Save and run (⌘↵)`
					}
				>
					{isStarting ? (
						<LoaderCircleIcon className="animate-spin" />
					) : (
						<PlayIcon />
					)}
					{isDirty || isNew ? t`Save and run` : t`Run`}
				</Button>
				<DropdownMenu>
					<DropdownMenuTrigger
						aria-label={t`More ways to run`}
						disabled={isReadOnly || live !== undefined || refusal !== undefined}
						render={
							<Button
								size="icon-sm"
								className="rounded-s-none border-s border-s-primary-foreground/20"
							/>
						}
					>
						<ChevronDownIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-72">
						<DropdownMenuItem onClick={() => startRun({})}>
							{isDirty || isNew ? t`Save and run` : t`Run`}
							<DropdownMenuShortcut>{"⌘↵"}</DropdownMenuShortcut>
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={selected === undefined}
							onClick={() => selected && startRun({ upTo: selected.key })}
						>
							{t`Run to the selected step`}
							<DropdownMenuShortcut>{"⇧↵"}</DropdownMenuShortcut>
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={selected === undefined || shown.run === undefined}
							onClick={() =>
								selected &&
								shown.run &&
								startRun({ fromStepKey: selected.key, fromRunId: shown.run.id })
							}
						>
							{t`Run from the selected step`}
						</DropdownMenuItem>
						<DropdownMenuItem onClick={() => startRun({ askValues: true })}>
							{t`Run with other inputs…`}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</div>
	);
}

function ProblemsBadge() {
	const { t } = useLingui();
	const { check } = useEditor();
	const refusal = check.refusal;
	if (check.isChecking && refusal == null)
		return (
			<Badge variant="secondary" className="text-foreground-faint">
				<LoaderCircleIcon className="animate-spin" />
				{t`Checking`}
			</Badge>
		);
	if (check.hasFailed)
		return (
			<Badge
				variant="secondary"
				className="text-warning-text"
				title={t`The server did not answer the check. Your draft is kept in this browser.`}
			>
				<CircleAlertIcon />
				{t`Cannot check`}
			</Badge>
		);
	if (refusal == null)
		return (
			<Badge variant="secondary" className="text-success">
				<CheckIcon />
				{t`No problems`}
			</Badge>
		);
	return (
		<Badge
			variant="secondary"
			render={<button type="button" />}
			title={refusal.message}
			onClick={() => {
				if (refusal.step_id !== null)
					useEditorStore.setState({
						selectedId: refusal.step_id,
						focusId: refusal.step_id,
					});
			}}
			className={cn("cursor-pointer text-destructive hover:bg-destructive/10")}
		>
			<CircleAlertIcon />
			{t`1 problem`}
		</Badge>
	);
}
