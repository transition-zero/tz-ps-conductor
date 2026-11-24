import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
	type FileProblem,
	type Ignored,
	type ImportPlan,
	MAX_COLUMNS,
	MAX_ROWS,
	type PlannedRow,
	planImport,
	type Reason,
	readComponentFile,
	reasonId,
} from "@/features/components/import-plan";
import type { EditScope } from "@/features/components/use-edit-scope";
import type { TypeNoun } from "@/features/components/use-range-writes";
import { stepsOf, type TypeSeries } from "@/features/components/utils";
import { currentName, type DraftRow } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";
import { shownValue } from "@/features/drafts/utils";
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

const MAX_BYTES = 5_000_000;

const NAMED = 3;

export interface ImportDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	// Undefined while the rows are read again after the network moves on, until when the
	// dialog keeps its file but cannot apply it.
	editing: EditScope | undefined;
	description: ComponentTypeDescription;
	rows: readonly DraftRow[];
	series: TypeSeries;
	noun: TypeNoun;
}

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
	useEffect(() => {
		const shown = undos.current;
		return () => {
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
					{...props}
					editing={scope}
					current={editing !== undefined}
					undos={undos.current}
					onDone={() => onOpenChange(false)}
				/>
			)}
		</Dialog>
	);
}

function ImportDialogContent({
	editing,
	description,
	rows,
	series,
	noun,
	current,
	undos,
	onDone,
}: Omit<ImportDialogProps, "open" | "onOpenChange" | "editing"> & {
	editing: EditScope;
	// Whether `editing` is the scope of the rows now shown.
	current: boolean;
	undos: Map<string, () => void>;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const input = useRef<HTMLInputElement>(null);
	const [loaded, setLoaded] = useState<Loaded>();
	const [tooMany, setTooMany] = useState(false);
	const [over, setOver] = useState(false);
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
	// Once applied, the plan stays as it was written, whatever the draft does next.
	const [applied, setApplied] = useState<ImportPlan>();
	const writing = useRef(false);
	const planned = useMemo(() => {
		if (applied !== undefined) return undefined;
		if (loaded === undefined || !("read" in loaded)) return undefined;
		if ("problem" in loaded.read) return { problem: loaded.read.problem };
		return planImport(loaded.read, { description, rows, series, held });
	}, [applied, loaded, description, rows, series, held]);
	const plan =
		applied ??
		(planned !== undefined && "rows" in planned ? planned : undefined);
	const problem =
		loaded !== undefined && "problem" in loaded
			? loaded.problem
			: planned !== undefined && "problem" in planned
				? fileProblem(planned.problem)
				: undefined;
	const reading =
		loaded !== undefined && problem === undefined && plan === undefined;

	const outcome = plan === undefined ? undefined : outcomeOf(plan);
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

	const apply = () => {
		if (!current || plan === undefined || outcome === undefined || total === 0)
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
		const undo = editing.importRows(writes, creates);
		const changed = i18n.number(outcome.changed.length);
		const added = i18n.number(outcome.added.length);
		const id: string = toast.add({
			title: plural(total, {
				one: `# ${one} in your draft`,
				other: `# ${other} in your draft`,
			}),
			description: [
				outcome.changed.length > 0 ? t`${changed} changed` : "",
				outcome.added.length > 0 ? t`${added} added` : "",
			]
				.filter((each) => each !== "")
				.join(" · "),
			type: "success",
			...(undo !== undefined && {
				actionProps: {
					children: t`Undo import`,
					onClick: () => {
						if (!undos.has(id)) return;
						undos.get(id)?.();
						undos.delete(id);
						toast.close(id);
						undo.undo();
					},
				},
				onClose: () => {
					undos.get(id)?.();
					undos.delete(id);
				},
			}),
		});
		if (undo !== undefined) {
			undos.set(
				id,
				undo.onStale(() => {
					undos.get(id)?.();
					undos.delete(id);
					toast.close(id);
				}),
			);
		}
		onDone();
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
	return (
		<DialogContent
			className={cn(
				"gap-6",
				plan === undefined ? "sm:max-w-140" : "sm:max-w-220",
			)}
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
					<ImportSummary plan={plan} outcome={outcome} noun={noun} />
					<ImportReasons outcome={outcome} />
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
				<Button type="button" variant="ghost" size="lg" onClick={onDone}>
					{t`Cancel`}
				</Button>
				<Button
					type="button"
					size="lg"
					disabled={total === 0 || !current}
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
	// What Import writes, in file order.
	shown: PlannedRow[];
	left: PlannedRow[];
}

function outcomeOf(plan: ImportPlan): Outcome {
	const outcome: Outcome = {
		changed: [],
		added: [],
		unchanged: 0,
		shown: [],
		left: [],
	};
	for (const row of plan.rows) {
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
	noun,
}: {
	plan: ImportPlan;
	outcome: Outcome;
	noun: TypeNoun;
}) {
	const { t, i18n } = useLingui();
	const { one, other } = noun;
	const { changed, added, unchanged, left } = outcome;
	const addedCount = i18n.number(added.length);
	const total = changed.length + added.length;
	const matches = total === 0 && left.length === 0 && unchanged > 0;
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
	const notTaken = useNotTaken(plan);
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

// By attribute, the series cells of the rows Import does not leave out.
function seriesCells(plan: ImportPlan): Map<string, number> {
	const counts = new Map<string, number>();
	for (const row of plan.rows) {
		if (row.state === "left") continue;
		for (const attribute of row.seriesKept) {
			counts.set(attribute, (counts.get(attribute) ?? 0) + 1);
		}
	}
	return counts;
}

function useNotTaken(plan: ImportPlan): string[] {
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
		...[...seriesCells(plan)].map(([attribute, cells]) =>
			plural(cells, {
				one: `${attribute}: # series cell is left as it is.`,
				other: `${attribute}: # series cells are left as they are.`,
			}),
		),
	];
}

function reasonText(reason: Reason, count: number): ReactNode {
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
				one: "# row has a name a component can't take",
				other: "# rows have a name a component can't take",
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
				one: "# row names a component your draft renames",
				other: "# rows name components your draft renames",
			});
		case "required": {
			const field = reason.field;
			return plural(count, {
				one: `# row has no ${field}`,
				other: `# rows have no ${field}`,
			});
		}
		case "held":
			return plural(count, {
				one: "# row names a component your draft already holds",
				other: "# rows name components your draft already holds",
			});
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

function ImportReasons({ outcome }: { outcome: Outcome }) {
	const { t } = useLingui();
	const lines = [
		...grouped(outcome.left, (row) => row.reasons).map((each) => ({
			...each,
			tone: "destructive" as const,
			note: t`Left out`,
		})),
		...grouped(outcome.shown, (row) => row.warnings).map((each) => ({
			...each,
			tone: "warning" as const,
			note: t`Trimmed`,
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
					text={reasonText(reason, rows.length)}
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
	text,
	rows,
	tone,
	note,
}: {
	text: ReactNode;
	rows: readonly PlannedRow[];
	tone: "destructive" | "warning";
	note: string;
}) {
	const { t, i18n } = useLingui();
	const [open, setOpen] = useState(false);
	const [count, setCount] = useState(PAGE);
	const rowLabel = ({ row, name }: PlannedRow) => {
		const number = i18n.number(row);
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
	"sticky top-0 z-1 h-8.5 border-e border-b bg-background px-2.5 text-start text-xs font-semibold whitespace-nowrap text-muted-foreground last:border-e-0";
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
									<span>{row.name}</span>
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
														: plural(kept, {
																one: "Series · # step",
																other: "Series · # steps",
															})}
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
