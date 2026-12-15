import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	ComponentBody,
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import Papa from "papaparse";
import {
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type ComponentFile,
	columnReads,
	type FileProblem,
	type Ignored,
	type ImportPlan,
	type ImportTarget,
	MAX_COLUMNS,
	MAX_ROWS,
	type PlannedRow,
	planImport,
	type Reason,
	readComponentFile,
	reasonId,
} from "@/features/components/import-plan";
import { trackImported, trackUndone } from "@/features/components/track-edits";
import type {
	EditScope,
	ImportLeft,
	WriteUndo,
} from "@/features/components/use-edit-scope";
import { useImportReferenceNames } from "@/features/components/use-import-reference-names";
import type { TypeNoun } from "@/features/components/use-range-writes";
import {
	gridFields,
	seriesLabel,
	stepsOf,
	type TypeSeries,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import { isExpressionField } from "@/features/constraints/constraint-fields";
import type { ConstraintCheckSource } from "@/features/constraints/use-constraint-check-context";
import { useImportExpressionCheck } from "@/features/constraints/use-import-expression-check";
import { currentName, type DraftRow } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";
import { shownValue, singular } from "@/features/drafts/utils";
import { typeNounOne } from "@/features/networks/utils";
import { saveFile } from "@/lib/save-file";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import {
	ArrowRightIcon,
	CheckIcon,
	ChevronRightIcon,
	FileUpIcon,
	TriangleAlertIcon,
} from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";
import { toast } from "@/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

const MAX_BYTES = 5_000_000;

const NAMED = 3;

const NO_READS = { fields: [], types: new Set<string>() };

// Files dropped on the window outside a dialog.
export interface DroppedFiles {
	files: readonly File[];
}

export interface ImportDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	dropped: DroppedFiles | undefined;
	// Undefined while the rows are read again after the network moves on, until when the
	// dialog keeps its file but cannot apply it.
	editing: EditScope | undefined;
	description: ComponentTypeDescription;
	rows: readonly DraftRow[];
	series: TypeSeries;
	noun: TypeNoun;
	// What the type's expressions are checked against, as the form checks them; none for
	// a type without expressions.
	expressionCheck?: ConstraintCheckSource;
}

type Existing = "update" | "skip" | "rename";

type Loaded =
	| { file: File; pending: true }
	| { file: File; problem: string }
	| { file: File; read: ReturnType<typeof readComponentFile> };

export function ImportDialog({
	open,
	onOpenChange,
	editing,
	...props
}: ImportDialogProps) {
	// A toast's Undo would take back a change on a page the person has left.
	const undos = useRef(new Map<string, () => void>());
	// An import stored after the page is left says nothing.
	const left = useRef(false);
	useEffect(() => {
		const shown = undos.current;
		left.current = false;
		return () => {
			left.current = true;
			for (const [id, stop] of [...shown]) {
				stop();
				toast.close(id);
			}
			shown.clear();
		};
	}, []);
	// Each opening starts afresh; a closing dialog keeps what it showed.
	const [opened, setOpened] = useState({ open, count: 0 });
	if (opened.open !== open) {
		setOpened({ open, count: opened.count + (open ? 1 : 0) });
	}
	const [last, setLast] = useState(editing);
	if (editing !== undefined && editing !== last) setLast(editing);
	const scope = editing ?? last;
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			{scope !== undefined && (
				<ImportDialogContent
					key={opened.count}
					open={open}
					{...props}
					editing={scope}
					current={editing !== undefined}
					undos={undos.current}
					pageLeft={left}
					onDone={() => onOpenChange(false)}
				/>
			)}
		</Dialog>
	);
}

function ImportDialogContent({
	open,
	dropped,
	editing,
	description,
	rows,
	series,
	noun,
	expressionCheck,
	current,
	undos,
	pageLeft,
	onDone,
}: Omit<ImportDialogProps, "onOpenChange" | "editing"> & {
	editing: EditScope;
	// Whether `editing` is the scope of the rows now shown.
	current: boolean;
	undos: Map<string, () => void>;
	pageLeft: { readonly current: boolean };
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const input = useRef<HTMLInputElement>(null);
	const [loaded, setLoaded] = useState<Loaded>();
	const [tooMany, setTooMany] = useState(false);
	const [existing, setExisting] = useState<Existing>("update");
	const [over, setOver] = useState(false);
	const reads = useMemo(
		() =>
			loaded !== undefined && "read" in loaded && !("problem" in loaded.read)
				? columnReads(loaded.read, { description, rows, series })
				: NO_READS,
		[loaded, description, rows, series],
	);
	const references = useImportReferenceNames(
		editing,
		description,
		reads.fields,
		reads.types,
		editing.base,
		open,
	);
	const { one, other } = noun;

	const take = (files: readonly File[]) => {
		setOver(false);
		if (files.length === 0) return;
		setTooMany(files.length > 1);
		const [file] = files;
		if (files.length > 1 || file === undefined) {
			setLoaded(undefined);
			return;
		}
		const name = file.name;
		if (!name.toLowerCase().endsWith(".csv")) {
			setLoaded({ file, problem: t`${name} is not a .csv file.` });
			return;
		}
		if (file.size > MAX_BYTES) {
			setLoaded({
				file,
				problem: t`The file is larger than 5 MB, the most an import takes.`,
			});
			return;
		}
		const settle = (next: Loaded) =>
			setLoaded((was) => (was?.file === file ? next : was));
		file.text().then(
			(text) => settle({ file, read: readComponentFile(text) }),
			() =>
				settle({ file, problem: t`Couldn't read the file. Choose it again.` }),
		);
		setLoaded({ file, pending: true });
	};
	const seen = useRef<DroppedFiles | undefined>(undefined);
	useEffect(() => {
		if (dropped === undefined || dropped === seen.current) return;
		seen.current = dropped;
		take(dropped.files);
	});

	const fileProblem = (problem: FileProblem): string => {
		switch (problem.kind) {
			case "csv":
				return problem.message;
			case "empty":
				return t`The file needs a header row and at least one row of values.`;
			case "unheaded": {
				const column = i18n.number(problem.column);
				return t`Column ${column} has values but no header.`;
			}
			case "repeated": {
				const header = problem.header;
				return t`Two columns are headed ${header}.`;
			}
			case "no-name":
				return t`The file has no name column.`;
			case "claimed": {
				const { first, second, target } = problem;
				return t`${first} and ${second} both name ${target}.`;
			}
			case "too-many": {
				const count = i18n.number(problem.rows);
				const most = i18n.number(MAX_ROWS);
				return t`The file has ${count} rows. An import takes at most ${most}.`;
			}
			case "too-wide": {
				const count = i18n.number(problem.columns);
				const most = i18n.number(MAX_COLUMNS);
				return t`The file has ${count} columns. An import takes at most ${most}.`;
			}
		}
	};

	const draft = useDraft(editing.project, editing.name);
	const held = useMemo(
		() =>
			new Set([
				...editing.namesInUse(""),
				...(draft?.entries ?? [])
					.filter((entry) => entry.type === editing.type)
					.flatMap((entry) => [entry.name, currentName(entry)]),
			]),
		[editing, draft],
	);
	const names = useMemo(
		() => ({
			of: editing.nameOf,
			// A component type takes and matches a name exactly as the file gives it; a
			// constraint as its API strips and compares names.
			stored:
				editing.type === CUSTOM_CONSTRAINTS
					? editing.nameOf
					: (name: string) => name,
			key:
				editing.type === CUSTOM_CONSTRAINTS
					? editing.nameKey
					: (name: string) => name,
			// A row already named so clashes with none, so this asks the type's own rule.
			refused: (name: string) =>
				editing.nameProblem(name, {
					key: name,
					body: { name: editing.nameOf(name) } as ComponentBody,
					changed: [],
				}) !== undefined,
		}),
		[editing],
	);
	// Once applied, the plan stays as it was written, whatever the draft does next.
	const [applied, setApplied] = useState<ImportPlan>();
	const writing = useRef(false);
	const renaming = existing === "rename";
	// The file over the rows, once both are read, and why not.
	const read = useMemo(():
		| { file: ComponentFile; target: Omit<ImportTarget, "fieldProblem"> }
		| { problem: FileProblem }
		| "failed"
		| undefined => {
		if (applied !== undefined) return undefined;
		if (loaded === undefined || !("read" in loaded)) return undefined;
		if ("problem" in loaded.read) return { problem: loaded.read.problem };
		if (references === "failed" || references === undefined) return references;
		return {
			file: loaded.read,
			target: { description, rows, series, references, held, names },
		};
	}, [applied, loaded, references, description, rows, series, held, names]);
	// Planned first by the type's own rules; the server's check of the expressions a plan
	// writes then refuses more. A type with expressions plans both choices of Existing,
	// so the expressions checked stay the same when the choice changes and the review
	// stays drawn.
	const checksExpressions = description.fields.some((field) =>
		isExpressionField(editing.type, field.name),
	);
	const plans = useMemo(() => {
		if (read === undefined || read === "failed" || !("file" in read))
			return undefined;
		const plan = (rename: boolean) =>
			planImport(
				read.file,
				{ ...read.target, fieldProblem: editing.fieldProblem },
				rename,
			);
		return {
			update: checksExpressions || !renaming ? plan(false) : undefined,
			rename: checksExpressions || renaming ? plan(true) : undefined,
		};
	}, [read, editing, checksExpressions, renaming]);
	const instant =
		plans === undefined ? read : renaming ? plans.rename : plans.update;
	const expressions = useMemo(() => {
		if (plans === undefined) return undefined;
		const planned = [plans.update, plans.rename].filter(
			(each): each is ImportPlan => each !== undefined && "rows" in each,
		);
		return writtenExpressions(planned, editing.type);
	}, [plans, editing.type]);
	const checked = useImportExpressionCheck(expressionCheck, expressions);
	const planned = useMemo(() => {
		if (
			instant === undefined ||
			instant === "failed" ||
			!("rows" in instant) ||
			read === undefined ||
			read === "failed" ||
			!("file" in read)
		)
			return instant;
		if (checked === undefined) return undefined;
		if (checked.errors.size === 0) return instant;
		return planImport(
			read.file,
			{
				...read.target,
				fieldProblem: (field, text) =>
					editing.fieldProblem?.(field, text) ??
					(isExpressionField(editing.type, field)
						? checked.errors.get(text)
						: undefined),
			},
			renaming,
		);
	}, [read, instant, checked, editing, renaming]);
	const failed = checked?.failed;
	const blocked =
		failed !== undefined &&
		planned !== undefined &&
		planned !== "failed" &&
		"rows" in planned;
	const plan =
		applied ??
		(planned !== undefined && planned !== "failed" && "rows" in planned
			? planned
			: undefined);
	const detail = failed?.detail;
	const unchecked = !blocked
		? undefined
		: detail === undefined
			? t`Couldn't check: the server did not answer.`
			: t`Couldn't check: ${detail}`;
	const problem =
		loaded !== undefined && "problem" in loaded
			? loaded.problem
			: planned === "failed"
				? t`Couldn't read the components this type refers to. Close and try again.`
				: planned !== undefined && "problem" in planned
					? fileProblem(planned.problem)
					: undefined;
	const reading =
		loaded !== undefined && problem === undefined && plan === undefined;

	const outcome = plan === undefined ? undefined : outcomeOf(plan, existing);
	const total =
		outcome === undefined ? 0 : outcome.changed.length + outcome.added.length;
	const planRows = plural(plan?.rows.length ?? 0, {
		one: "# row",
		other: "# rows",
	});
	const planColumns = plural(plan?.columns ?? 0, {
		one: "# column",
		other: "# columns",
	});
	const importButton = useRef<HTMLButtonElement>(null);
	const focusedFor = useRef<Loaded | undefined>(undefined);
	const ready = applied === undefined && total > 0 && current && !blocked;
	useEffect(() => {
		if (!ready || focusedFor.current === loaded) return;
		focusedFor.current = loaded;
		importButton.current?.focus();
	}, [ready, loaded]);

	const apply = () => {
		if (
			!current ||
			blocked ||
			plan === undefined ||
			outcome === undefined ||
			total === 0
		)
			return;
		if (writing.current) return;
		writing.current = true;
		setApplied(plan);
		const writes = outcome.changed.flatMap((row) =>
			row.target === undefined
				? []
				: Object.entries(row.values).map(([field, value]) => ({
						row: row.target as DraftRow,
						field,
						value,
					})),
		);
		const creates = outcome.added.map((row) => ({
			...row.values,
			name: row.name,
		}));
		// The toast counts what the draft took, which another tab's draft can refuse.
		let undo: WriteUndo | undefined;
		let returned = false;
		let taken: ImportLeft | undefined;
		const report = () => {
			if (!returned || taken === undefined || pageLeft.current) return;
			const refused = taken;
			const changedRows = outcome.changed.filter(
				(row) => row.target === undefined || !refused.rows.includes(row.target),
			).length;
			const addedRows = outcome.added.filter(
				(row) => !refused.names.includes(row.name),
			).length;
			const total = changedRows + addedRows;
			if (total === 0) return;
			const changed = i18n.number(changedRows);
			const added = i18n.number(addedRows);
			// The write settles late, and may find its step already replaced.
			const live = undo?.current() ? undo : undefined;
			const id: string = toast.add({
				title: plural(total, {
					one: `# ${one} in your draft`,
					other: `# ${other} in your draft`,
				}),
				description: [
					changedRows > 0 ? t`${changed} changed` : "",
					addedRows > 0 ? t`${added} added` : "",
				]
					.filter((each) => each !== "")
					.join(" · "),
				type: "success",
				...(live !== undefined && {
					actionProps: {
						children: t`Undo import`,
						onClick: () => {
							if (!undos.has(id)) return;
							undos.get(id)?.();
							undos.delete(id);
							toast.close(id);
							live.undo();
							trackUndone("undo_import");
						},
					},
					onClose: () => {
						undos.get(id)?.();
						undos.delete(id);
					},
				}),
			});
			if (live !== undefined) {
				undos.set(
					id,
					live.onStale(() => {
						undos.get(id)?.();
						undos.delete(id);
						toast.close(id);
					}),
				);
			}
		};
		undo = editing.importRows(writes, creates, (refused) => {
			taken = refused;
			trackImported(editing.type, writes, creates, refused);
			report();
		});
		returned = true;
		report();
		onDone();
	};

	const onKeyDown = (event: KeyboardEvent) => {
		if (
			event.key !== "Enter" ||
			event.metaKey ||
			event.ctrlKey ||
			event.altKey ||
			event.nativeEvent.isComposing ||
			(event.target as HTMLElement).closest(
				"button, a, input, select, summary, textarea, [role='menu']",
			) !== null
		) {
			return;
		}
		event.preventDefault();
		apply();
	};

	const chooser = (
		<input
			ref={input}
			type="file"
			accept=".csv"
			hidden
			onChange={(event) => {
				take([...(event.target.files ?? [])]);
				event.target.value = "";
			}}
		/>
	);
	const choose = () => input.current?.click();
	const template = () =>
		saveFile(
			`${editing.type}-template.csv`,
			new Blob(
				[
					Papa.unparse({
						fields: [
							"name",
							...gridFields(description, [], {}).map((each) => each.name),
						],
						data: [],
					}),
				],
				{ type: "text/csv" },
			),
		);

	return (
		<DialogContent
			className={cn(
				"gap-6",
				plan === undefined ? "sm:max-w-140" : "sm:max-w-220",
			)}
			onKeyDown={onKeyDown}
			onDragOver={(event) => {
				if (!event.dataTransfer.types.includes("Files")) return;
				event.preventDefault();
				setOver(true);
			}}
			onDragLeave={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
					setOver(false);
				}
			}}
			onDrop={(event) => {
				if (!event.dataTransfer.types.includes("Files")) return;
				event.preventDefault();
				take([...event.dataTransfer.files]);
			}}
		>
			<DialogHeader>
				<DialogTitle>{t`Import ${other}`}</DialogTitle>
			</DialogHeader>
			{chooser}
			{loaded !== undefined && plan !== undefined ? (
				<div className="flex items-center justify-between gap-3 rounded-lg border bg-background px-3.5 py-2.5">
					<span className="min-w-0">
						<span className="block truncate font-medium">
							{loaded.file.name}
						</span>
						<span className="block text-xs text-muted-foreground tabular-nums">
							{t`${planRows} · ${planColumns}`}
						</span>
					</span>
					<button
						type="button"
						className="shrink-0 text-foreground-secondary underline-offset-2 hover:text-foreground hover:underline"
						onClick={choose}
					>
						{t`Change`}
					</button>
				</div>
			) : (
				<div className="flex flex-col gap-2">
					<div
						className={cn(
							"flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-8 text-center transition-colors",
							over
								? "border-ring bg-accent"
								: "border-border-strong bg-background",
						)}
					>
						<FileUpIcon
							strokeWidth={1.5}
							className="size-5 text-muted-foreground"
						/>
						<p className="text-foreground-secondary">
							{loaded !== undefined && problem !== undefined
								? loaded.file.name
								: t`Drop a .csv file here`}
						</p>
						<div className="flex items-center gap-2">
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={template}
							>
								{t`Download template`}
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={reading}
								onClick={choose}
							>
								{t`Choose file`}
							</Button>
						</div>
					</div>
					{(problem !== undefined || tooMany) && (
						<p role="alert" className="text-xs text-destructive">
							{tooMany ? t`Drop one file at a time.` : problem}
						</p>
					)}
				</div>
			)}
			{plan !== undefined && outcome !== undefined && (
				<>
					<ImportSummary
						plan={plan}
						outcome={outcome}
						existing={existing}
						onExistingChange={(next) => {
							// Choosing keeps focus on the choice; Enter must not import meanwhile.
							focusedFor.current = loaded;
							setExisting(next);
						}}
						noun={noun}
					/>
					{unchecked !== undefined && (
						<p role="alert" className="-mt-4 text-xs text-destructive">
							{unchecked}
						</p>
					)}
					<ImportReasons
						outcome={outcome}
						tokens={editing.tokens}
						named={editing.type === CUSTOM_CONSTRAINTS ? noun : undefined}
					/>
					{outcome.shown.length > 0 && (
						<ImportPreview
							outcome={outcome}
							fields={plan.fields}
							nameHeader={plan.nameHeader}
							series={series}
						/>
					)}
				</>
			)}
			<DialogFooter>
				{plan !== undefined && (
					<Button
						type="button"
						variant="ghost"
						size="lg"
						className="sm:me-auto"
						onClick={template}
					>
						{t`Download template`}
					</Button>
				)}
				<Button type="button" variant="ghost" size="lg" onClick={onDone}>
					{t`Cancel`}
				</Button>
				<Button
					ref={importButton}
					type="button"
					size="lg"
					disabled={total === 0 || !current || blocked}
					onClick={apply}
				>
					{total === 0
						? t`Import`
						: plural(total, {
								one: `Import # ${one}`,
								other: `Import # ${other}`,
							})}
				</Button>
			</DialogFooter>
		</DialogContent>
	);
}

interface Outcome {
	changed: PlannedRow[];
	added: PlannedRow[];
	unchanged: number;
	skipped: number;
	// Rows whose name the table or the draft holds; any one shows the Existing choice.
	clashes: number;
	// What Import writes, in file order.
	shown: PlannedRow[];
	left: PlannedRow[];
}

// The expressions the plans write, each once, sorted so that a new plan asks the same
// check.
function writtenExpressions(
	plans: readonly Pick<ImportPlan, "fields" | "rows">[],
	type: string,
): string[] {
	const written = new Set<string>();
	for (const plan of plans) {
		const fields = plan.fields.filter((field) =>
			isExpressionField(type, field.name),
		);
		for (const row of fields.length === 0 ? [] : plan.rows) {
			if (row.state === "left") continue;
			for (const field of fields) {
				const value = (row.state === "added" ? row.read : row.values)[
					field.name
				];
				if (typeof value === "string" && value.trim() !== "")
					written.add(value);
			}
		}
	}
	return [...written].sort();
}

function outcomeOf(plan: ImportPlan, existing: Existing): Outcome {
	const outcome: Outcome = {
		changed: [],
		added: [],
		unchanged: 0,
		skipped: 0,
		clashes: 0,
		shown: [],
		left: [],
	};
	for (const row of plan.rows) {
		const writes =
			row.target !== undefined &&
			(row.state === "changed" || row.state === "left");
		if (row.clash) outcome.clashes += 1;
		if (row.target !== undefined && existing === "skip") {
			if (writes) outcome.skipped += 1;
			else outcome.unchanged += 1;
			continue;
		}
		if (row.state === "left") outcome.left.push(row);
		else if (row.state === "unchanged") outcome.unchanged += 1;
		else {
			(row.state === "added" ? outcome.added : outcome.changed).push(row);
			outcome.shown.push(row);
		}
	}
	return outcome;
}

function ImportSummary({
	plan,
	outcome,
	existing,
	onExistingChange,
	noun,
}: {
	plan: ImportPlan;
	outcome: Outcome;
	existing: Existing;
	onExistingChange: (existing: Existing) => void;
	noun: TypeNoun;
}) {
	const { t, i18n } = useLingui();
	const { one, other } = noun;
	const { changed, added, unchanged, skipped, left } = outcome;
	const addedCount = i18n.number(added.length);
	const total = changed.length + added.length;
	const matches =
		total === 0 && left.length === 0 && unchanged > 0 && skipped === 0;
	const summary =
		[
			changed.length > 0
				? plural(changed.length, {
						one: `# ${one} changed`,
						other: `# ${other} changed`,
					})
				: "",
			added.length > 0 ? t`${addedCount} added` : "",
		]
			.filter((each) => each !== "")
			.join(" · ") ||
		(matches
			? t`Nothing to import. The file matches the table.`
			: t`Nothing to import`);
	const rest = [
		skipped > 0
			? plural(skipped, {
					one: `# ${one} already in the table skipped`,
					other: `# ${other} already in the table skipped`,
				})
			: "",
		unchanged > 0
			? plural(unchanged, {
					one: `# ${one} already matches`,
					other: `# ${other} already match`,
				})
			: "",
		plan.missing > 0
			? plural(plan.missing, {
					one: `# ${one} in the table isn't in the file and stays as it is`,
					other: `# ${other} in the table aren't in the file and stay as they are`,
				})
			: "",
	]
		.filter((each) => each !== "")
		.join(" · ");
	const notTaken = useNotTaken(plan, existing);
	const warned = outcome.shown.some((row) => row.warnings.length > 0);
	const clean =
		total > 0 && left.length === 0 && !warned && notTaken.length === 0;
	return (
		<div className="flex flex-col gap-1">
			<div className="flex min-h-7 items-center gap-2">
				{clean && <CheckIcon className="size-3.5 shrink-0 text-success" />}
				<span role="status" className="tabular-nums">
					{summary}
				</span>
				{outcome.clashes > 0 && (
					<span className="ms-auto flex items-center gap-2">
						<span className="text-muted-foreground">{t`Existing`}</span>
						<ToggleGroup
							size="xs"
							aria-label={t`Existing`}
							value={[existing]}
							onValueChange={(next) => {
								const [picked] = next;
								if (
									picked === "update" ||
									picked === "skip" ||
									picked === "rename"
								) {
									onExistingChange(picked);
								}
							}}
						>
							<ToggleGroupItem
								value="update"
								title={t`Write the file's values over ${other} already in the table`}
							>
								{t`Update`}
							</ToggleGroupItem>
							<ToggleGroupItem
								value="skip"
								title={t`Leave ${other} already in the table as they are`}
							>
								{t`Skip`}
							</ToggleGroupItem>
							<ToggleGroupItem
								value="rename"
								title={t`Add each as a new ${one} under the next free name`}
							>
								{t`Rename`}
							</ToggleGroupItem>
						</ToggleGroup>
					</span>
				)}
			</div>
			{rest !== "" && (
				<p className="text-muted-foreground tabular-nums">{rest}</p>
			)}
			{notTaken.map((line) => (
				<p key={line} className="text-muted-foreground">
					{line}
				</p>
			))}
		</div>
	);
}

// By attribute, the series cells of the rows Import writes over, which keep their series.
function seriesCells(
	plan: ImportPlan,
	existing: Existing,
): Map<string, number> {
	const counts = new Map<string, number>();
	if (existing === "skip") return counts;
	for (const row of plan.rows) {
		if (row.state === "left" || row.target === undefined) continue;
		for (const attribute of row.seriesKept) {
			counts.set(attribute, (counts.get(attribute) ?? 0) + 1);
		}
	}
	return counts;
}

function useNotTaken(plan: ImportPlan, existing: Existing): string[] {
	const { t, i18n } = useLingui();
	const names = (headers: readonly string[]) => {
		const shown = headers.slice(0, NAMED).join(", ");
		const more = i18n.number(headers.length - NAMED);
		return headers.length > NAMED ? t`${shown} and ${more} more` : shown;
	};
	const words: Record<Ignored, (headers: readonly string[]) => string> = {
		unknown: (headers) => {
			const listed = names(headers);
			const count = i18n.number(headers.length);
			return headers.length === 1
				? t`${listed} matches no field and is ignored.`
				: t`${count} columns match no field and are ignored: ${listed}.`;
		},
		output: (headers) => {
			const listed = names(headers);
			const count = i18n.number(headers.length);
			return headers.length === 1
				? t`${listed} is an output and is ignored.`
				: t`${count} columns are outputs and are ignored: ${listed}.`;
		},
		statistic: (headers) => {
			const listed = names(headers);
			return plural(headers.length, {
				one: `${listed} is a statistic and is ignored.`,
				other: `# columns are statistics and are ignored: ${listed}.`,
			});
		},
		unmapped: (headers) => {
			const listed = names(headers);
			const count = i18n.number(headers.length);
			return headers.length === 1
				? t`${listed} can't be written and is ignored.`
				: t`${count} columns can't be written and are ignored: ${listed}.`;
		},
		unit: (headers) => {
			const listed = names(headers);
			const count = i18n.number(headers.length);
			return headers.length === 1
				? t`${listed} names a unit other than its field's and is ignored.`
				: t`${count} columns name units other than their fields' and are ignored: ${listed}.`;
		},
	};
	return [
		...(Object.keys(words) as Ignored[])
			.filter((why) => plan.ignored[why].length > 0)
			.map((why) => words[why](plan.ignored[why])),
		...[...seriesCells(plan, existing)].map(([attribute, cells]) =>
			plural(cells, {
				one: `${attribute}: # series cell is left as it is.`,
				other: `${attribute}: # series cells are left as they are.`,
			}),
		),
	];
}

function reasonText(
	reason: Reason,
	count: number,
	typeLabel: (types: readonly string[]) => string,
	{ one, other }: TypeNoun,
): ReactNode {
	switch (reason.kind) {
		case "twice":
			return plural(count, {
				one: "# row shares its name with another row",
				other: "# rows share a name with another row",
			});
		case "no-name":
			return plural(count, {
				one: "# row has no name",
				other: "# rows have no name",
			});
		case "bad-name":
			return plural(count, {
				one: `# row has a name a ${one} can't take`,
				other: `# rows have a name a ${one} can't take`,
			});
		case "other-type":
			return plural(count, {
				one: "# row names another component type",
				other: "# rows name another component type",
			});
		case "deleted":
			return plural(count, {
				one: "# row is deleted in your draft",
				other: "# rows are deleted in your draft",
			});
		case "renamed":
			return plural(count, {
				one: `# row names a ${one} your draft renames`,
				other: `# rows name ${other} your draft renames`,
			});
		case "ambiguous":
			return plural(count, {
				one: `# row matches more than one ${one} in your draft`,
				other: `# rows match more than one ${one} in your draft`,
			});
		case "required": {
			const field = reason.field;
			return plural(count, {
				one: `# row has no ${field}`,
				other: `# rows have no ${field}`,
			});
		}
		case "reference": {
			const header = reason.header;
			const label = typeLabel(reason.types);
			return plural(count, {
				one: `${header}: # row names a ${label} this network doesn't have`,
				other: `${header}: # rows name a ${label} this network doesn't have`,
			});
		}
		case "held":
			return plural(count, {
				one: `# row names a ${one} your draft already holds`,
				other: `# rows name ${other} your draft already holds`,
			});
		case "invalid": {
			const header = reason.header;
			return plural(count, {
				one: `${header}: # row has an error`,
				other: `${header}: # rows have an error`,
			});
		}
		case "trimmed":
			return plural(count, {
				one: "# row has spaces around its name",
				other: "# rows have spaces around their names",
			});
		case "cell": {
			const header = reason.header;
			switch (reason.error) {
				case "number":
					return plural(count, {
						one: `# row has a ${header} that isn't a number`,
						other: `# rows have a ${header} that isn't a number`,
					});
				case "whole":
					return plural(count, {
						one: `# row has a ${header} that isn't a whole number`,
						other: `# rows have a ${header} that isn't a whole number`,
					});
				case "bool":
					return plural(count, {
						one: `# row has a ${header} that isn't true or false`,
						other: `# rows have a ${header} that isn't true or false`,
					});
				case "series":
					return plural(count, {
						one: `# row has a ${header} that holds a series, which an import can't take`,
						other: `# rows have a ${header} that holds a series, which an import can't take`,
					});
				case "curve":
					return plural(count, {
						one: `# row has a ${header} that holds a curve, which an import can't take`,
						other: `# rows have a ${header} that holds a curve, which an import can't take`,
					});
			}
		}
	}
}

function grouped(
	rows: readonly PlannedRow[],
	pick: (row: PlannedRow) => Reason[],
) {
	const by = new Map<string, { reason: Reason; rows: PlannedRow[] }>();
	for (const row of rows) {
		for (const reason of new Map(
			pick(row).map((each) => [reasonId(each), each]),
		).values()) {
			const id = reasonId(reason);
			const group = by.get(id);
			if (group === undefined) by.set(id, { reason, rows: [row] });
			else group.rows.push(row);
		}
	}
	return [...by.values()].sort((a, b) => b.rows.length - a.rows.length);
}

function ImportReasons({
	outcome,
	tokens,
	named,
}: {
	outcome: Outcome;
	tokens: ReadonlyMap<string, string>;
	// What a row's name names, for a type that is no component type.
	named: TypeNoun | undefined;
}) {
	const { t } = useLingui();
	const noun = named ?? {
		one: t({
			message: "component",
			context: "a single component of an unknown type, inside a sentence",
		}),
		other: t({
			message: "components",
			context: "components of an unknown type, inside a sentence",
		}),
	};
	const typeLabel = (types: readonly string[]) =>
		types
			.map((type) => typeNounOne(tokens.get(type) ?? "") ?? singular(type))
			.reduce((list, next) => t`${list} or ${next}`);
	const lines = [
		...grouped(outcome.left, (row) => row.reasons).map((each) => ({
			...each,
			tone: "destructive" as const,
			note: t`Left out`,
		})),
		...grouped(outcome.shown, (row) => row.warnings).map((each) => ({
			...each,
			tone: "warning" as const,
			note: each.reason.kind === "trimmed" ? t`Trimmed` : t`Saving will warn`,
		})),
	];
	if (lines.length === 0) return null;
	return (
		<ul
			aria-label={t`Problems`}
			className="-mt-2 overflow-hidden rounded-lg border"
		>
			{lines.map(({ reason, rows, tone, note }) => (
				<ImportReasonsLine
					key={`${tone}/${reasonId(reason)}`}
					reason={reason}
					text={reasonText(reason, rows.length, typeLabel, noun)}
					rows={rows}
					tone={tone}
					note={note}
				/>
			))}
		</ul>
	);
}

const PAGE = 200;

// The rows are drawn only while open, a page at a time.
function ImportReasonsLine({
	reason,
	text,
	rows,
	tone,
	note,
}: {
	reason: Reason;
	text: ReactNode;
	rows: readonly PlannedRow[];
	tone: "destructive" | "warning";
	note: string;
}) {
	const { t, i18n } = useLingui();
	const [open, setOpen] = useState(false);
	const [count, setCount] = useState(PAGE);
	const rowLabel = ({
		row,
		fileName: name,
		read,
		target,
		refusals,
	}: PlannedRow) => {
		const number = i18n.number(row);
		const value =
			reason.kind === "reference"
				? (read[reason.field] ?? target?.body[reason.field])
				: reason.kind === "invalid"
					? refusals[reason.field]
					: undefined;
		if (typeof value === "string" && value !== "") {
			return t`Row ${number} · ${name} · ${value}`;
		}
		return name === "" ? t`Row ${number}` : t`Row ${number} · ${name}`;
	};
	const more = i18n.number(Math.min(PAGE, rows.length - count));
	return (
		<li className="border-t first:border-t-0">
			<details
				className="group"
				onToggle={(event) => setOpen(event.currentTarget.open)}
			>
				<summary className="flex h-9 cursor-pointer list-none items-center gap-2 px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
					<TriangleAlertIcon
						strokeWidth={1.75}
						className={cn(
							"size-3.5 shrink-0",
							tone === "destructive" ? "text-destructive" : "text-warning",
						)}
					/>
					<span className="min-w-0 flex-1 truncate tabular-nums">{text}</span>
					<span className="shrink-0 text-xs text-muted-foreground">{note}</span>
					<ChevronRightIcon
						aria-hidden
						className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
					/>
				</summary>
				{open && (
					<ScrollArea
						viewportClassName="max-h-40"
						className="px-3 pb-2 ps-8.5 text-muted-foreground tabular-nums"
					>
						<ul>
							{rows.slice(0, count).map((row) => (
								<li key={row.row}>{rowLabel(row)}</li>
							))}
						</ul>
						{rows.length > count && (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								onClick={() => setCount(count + PAGE)}
							>
								{t`Show ${more} more`}
							</Button>
						)}
					</ScrollArea>
				)}
			</details>
		</li>
	);
}

const HEAD =
	"sticky top-0 z-1 h-8.5 border-e border-b bg-card px-2.5 text-start text-xs font-semibold whitespace-nowrap text-muted-foreground last:border-e-0";
const CELL = "h-8.5 border-e border-b px-2.5 whitespace-nowrap last:border-e-0";

const isNumber = (field: FieldDescription) =>
	field.value_type === "float" || field.value_type === "int";

function ImportPreview({
	outcome,
	fields,
	nameHeader,
	series,
}: {
	outcome: Outcome;
	fields: readonly FieldDescription[];
	nameHeader: string;
	series: TypeSeries;
}) {
	const { t, i18n } = useLingui();
	const [count, setCount] = useState(PAGE);
	const steps = (row: PlannedRow, field: FieldDescription) =>
		row.target === undefined
			? undefined
			: stepsOf(series, field.name, row.target.key);
	const held = (row: PlannedRow, field: FieldDescription) => {
		const value = row.target?.body[field.name];
		return value === undefined || value === null ? field.default : value;
	};
	const writes = (row: PlannedRow, field: FieldDescription) =>
		(row.state === "added" ? row.read : row.values)[field.name] !== undefined;
	const columns = fields.filter((field) =>
		outcome.shown.some(
			(row) => writes(row, field) || row.seriesKept.includes(field.name),
		),
	);
	const show = (value: unknown) =>
		value === undefined || value === null || value === ""
			? "—"
			: shownValue(i18n, value);
	const shown = i18n.number(Math.min(count, outcome.shown.length));
	const of = i18n.number(outcome.shown.length);
	const more = i18n.number(Math.min(PAGE, outcome.shown.length - count));
	return (
		<>
			<div className="max-h-96 overflow-auto rounded-lg border">
				<table
					aria-label={t`Rows to import`}
					className="w-max min-w-full border-separate border-spacing-0 tabular-nums [&_tbody_tr:last-child>td]:border-b-0"
				>
					<thead>
						<tr>
							<th className={cn(HEAD, "start-0 z-2 min-w-40")}>{nameHeader}</th>
							{columns.map((field) => (
								<th
									key={field.name}
									className={cn(HEAD, isNumber(field) && "text-end")}
								>
									{field.name}
									{field.unit !== null && (
										<span className="ms-1 font-normal text-foreground-faint">
											{field.unit}
										</span>
									)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{outcome.shown.slice(0, count).map((row) => (
							<tr key={row.name}>
								<td
									className={cn(CELL, "sticky start-0 z-1 bg-card font-medium")}
								>
									<span>{row.target?.body.name ?? row.name}</span>
									{row.name !== row.fileName && (
										<span className="ms-2 text-xs font-normal text-muted-foreground">
											{t`Renamed from ${row.fileName}`}
										</span>
									)}
									{row.state === "added" && (
										<Badge
											variant="secondary"
											className="ms-2 bg-brand-soft align-middle text-brand"
										>
											{t`New`}
										</Badge>
									)}
								</td>
								{columns.map((field) => {
									const next =
										row.state === "added"
											? row.read[field.name]
											: row.values[field.name];
									const kept =
										next === undefined ? steps(row, field) : undefined;
									return (
										<td
											key={field.name}
											className={cn(CELL, isNumber(field) && "text-end")}
										>
											{row.state === "changed" && next !== undefined ? (
												<>
													<span className="text-muted-foreground">
														{show(held(row, field))}
													</span>
													<ArrowRightIcon
														aria-hidden
														className="mx-1.5 inline size-3 text-foreground-faint"
													/>
													<span className="rounded-md bg-warning/15 px-1.5 py-0.5">
														{show(next)}
													</span>
												</>
											) : (
												<span
													className={
														row.state === "added"
															? undefined
															: "text-foreground-secondary"
													}
												>
													{kept === undefined
														? show(next ?? held(row, field))
														: seriesLabel(kept)}
												</span>
											)}
										</td>
									);
								})}
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{outcome.shown.length > count && (
				<p className="-mt-4 flex items-center gap-2 text-xs text-foreground-faint tabular-nums">
					{t`Showing ${shown} of ${of}`}
					<Button
						type="button"
						variant="ghost"
						size="xs"
						onClick={() => setCount(count + PAGE)}
					>
						{t`Show ${more} more`}
					</Button>
				</p>
			)}
		</>
	);
}
