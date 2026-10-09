import { useQueries, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { DataGridEditorProps } from "#/lib/data-grid";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { getListFrameworkStandardTypesQueryOptions } from "#/sdk/generated/registry/registry";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "#/ui/components/command";
import { Input } from "#/ui/components/input";
import {
	type Draft,
	type DraftRow,
	emptyDraft,
	overlayRows,
} from "../draft/draft";
import {
	componentRowsQueryOptions,
	useComponentRows,
} from "../rows/component-rows";
import { useDraft } from "../use-draft";
import { nameProblem, namesInUse, parseValue } from "./values";

export interface NetworkScope {
	project: string;
	network: string;
	framework: string;
}

export interface EditContext extends NetworkScope {
	type: string;
	componentType: string;
	edit: (row: DraftRow, field: string, value: unknown) => void;
	rename: (row: DraftRow, name: string) => void;
}

export interface ReferenceTarget {
	componentType: string;
	token: string;
}

type EditorProps = DataGridEditorProps<DraftRow>;

const NO_DRAFT = emptyDraft("");

function EditorPanel({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	return (
		<div className="flex w-64 flex-col gap-2 rounded-lg border bg-popover p-2 text-popover-foreground text-sm shadow-md">
			<p className="px-1 text-muted-foreground text-xs">{title}</p>
			{children}
		</div>
	);
}

function editorTitle(field: FieldDescription): string {
	return field.unit === null
		? field.display_name
		: `${field.display_name} · ${field.unit}`;
}

function defaultPlaceholder(field: FieldDescription): string | undefined {
	return field.default === null || field.default === ""
		? undefined
		: `default ${String(field.default)}`;
}

export function defaultLabel(field: FieldDescription): string {
	return field.default === null || field.default === ""
		? "Reset to default"
		: `Reset to default (${String(field.default)})`;
}

// Enter or a click elsewhere keeps a valid edit; Escape, or an edit that does not
// parse when focus leaves, leaves the cell as it was.
function TextEditor({
	label,
	initial,
	placeholder,
	numeric = false,
	cell,
	check,
	onCommit,
	close,
}: {
	label: string;
	initial: string;
	placeholder?: string;
	numeric?: boolean;
	cell: EditorProps["cell"];
	check: (text: string) => { value: unknown } | { error: string };
	onCommit: (value: unknown) => void;
	close: () => void;
}) {
	const [text, setText] = useState(initial);
	const [error, setError] = useState<string>();
	const input = useRef<HTMLInputElement>(null);
	// Read on unmount, which a click elsewhere causes without a blur.
	const pending = useRef({ text: initial, settled: false });
	const latest = useRef({ check, onCommit });
	latest.current = { check, onCommit };

	useLayoutEffect(() => {
		input.current?.focus();
		input.current?.select();
	}, []);

	useEffect(
		() => () => {
			const { text, settled } = pending.current;
			if (settled || text === initial) {
				return;
			}
			const checked = latest.current.check(text);
			if ("value" in checked) {
				latest.current.onCommit(checked.value);
			}
		},
		[initial],
	);

	const submit = (): boolean => {
		const checked = check(text);
		if ("error" in checked) {
			setError(checked.error);
			return false;
		}
		pending.current.settled = true;
		onCommit(checked.value);
		close();
		return true;
	};

	return (
		<div style={{ width: cell.width }}>
			<Input
				ref={input}
				value={text}
				placeholder={placeholder}
				aria-label={label}
				aria-invalid={error !== undefined}
				onChange={(event) => {
					setText(event.target.value);
					pending.current.text = event.target.value;
					setError(undefined);
				}}
				onKeyDownCapture={(event) => {
					if (event.key === "Escape") {
						pending.current.settled = true;
					}
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter") {
						return;
					}
					// AG Grid's popup wrapper ends the edit on any Enter that reaches it.
					if (event.nativeEvent.isComposing) {
						event.stopPropagation();
						return;
					}
					event.preventDefault();
					if (!submit()) {
						event.stopPropagation();
					}
				}}
				style={{ height: Math.max(cell.height, 32) }}
				className={cn(
					"rounded-none bg-background shadow-none dark:bg-background",
					numeric && "text-end tabular-nums",
				)}
			/>
			{error !== undefined && (
				<p
					role="alert"
					className="mt-1 w-max max-w-64 rounded-md border bg-popover px-2 py-1 text-destructive text-xs shadow-md"
				>
					{error}
				</p>
			)}
		</div>
	);
}

function asText(value: unknown): string {
	return value === null || value === undefined ? "" : String(value);
}

export function valueEditor(field: FieldDescription, context: EditContext) {
	return function ValueEditor({ row, close, cell }: EditorProps) {
		if (field.value_type === "bool") {
			const commit = (value: boolean | null) => {
				context.edit(row, field.name, value);
				close();
			};
			return (
				<EditorPanel title={editorTitle(field)}>
					<Command className="rounded-md! p-0">
						<CommandList>
							<CommandGroup>
								{[true, false].map((choice) => (
									<CommandItem
										key={String(choice)}
										value={String(choice)}
										data-checked={row.body[field.name] === choice}
										onSelect={() => commit(choice)}
									>
										{String(choice)}
									</CommandItem>
								))}
							</CommandGroup>
							{field.required !== true && (
								<>
									<CommandSeparator />
									<CommandGroup>
										<CommandItem value="reset" onSelect={() => commit(null)}>
											{defaultLabel(field)}
										</CommandItem>
									</CommandGroup>
								</>
							)}
						</CommandList>
					</Command>
				</EditorPanel>
			);
		}
		return (
			<TextEditor
				label={field.display_name}
				initial={asText(row.body[field.name])}
				placeholder={defaultPlaceholder(field)}
				numeric={field.value_type === "int" || field.value_type === "float"}
				cell={cell}
				check={(text) => parseValue(field, text)}
				onCommit={(value) => context.edit(row, field.name, value)}
				close={close}
			/>
		);
	};
}

function listedNames(
	draft: Draft | undefined,
	target: ReferenceTarget,
	saved: readonly ComponentBody[],
): string[] {
	return overlayRows(
		draft ?? NO_DRAFT,
		target.token,
		target.componentType,
		saved,
	)
		.filter((row) => row.status !== "deleted")
		.map((row) => row.body.name);
}

// Every name a reference field may take, as the draft leaves them; undefined until
// each target type and standard-type list has loaded.
export function useListedNames(
	scope: NetworkScope,
	targets: readonly ReferenceTarget[],
	catalogue: boolean,
): ReadonlySet<string> | undefined {
	const draft = useDraft(scope.project, scope.network);
	const rows = useQueries({
		queries: targets.map((target) =>
			componentRowsQueryOptions(scope.project, scope.network, target.token),
		),
	});
	const standard = useQueries({
		queries: (catalogue ? targets : []).map((target) =>
			getListFrameworkStandardTypesQueryOptions(scope.framework, target.token),
		),
	});
	if ([...rows, ...standard].some((query) => query.data === undefined)) {
		return undefined;
	}
	return new Set([
		...targets.flatMap((target, index) =>
			listedNames(draft, target, rows[index]?.data?.items ?? []),
		),
		...standard.flatMap(
			(query) => query.data?.items.map((item) => item.name) ?? [],
		),
	]);
}

function TargetNames({
	context,
	target,
	current,
	onPick,
}: {
	context: NetworkScope;
	target: ReferenceTarget;
	current: unknown;
	onPick: (name: string) => void;
}) {
	const rows = useQuery(
		componentRowsQueryOptions(context.project, context.network, target.token),
	);
	const draft = useDraft(context.project, context.network);
	if (rows.data === undefined) {
		return (
			<CommandGroup heading={target.componentType}>
				<p className="px-2 py-1.5 text-muted-foreground text-xs">
					{rows.isError ? "Names could not be loaded." : "Loading…"}
				</p>
			</CommandGroup>
		);
	}
	const names = listedNames(draft, target, rows.data.items).sort((a, b) =>
		a.localeCompare(b),
	);
	return (
		<CommandGroup heading={`${target.componentType} (${names.length})`}>
			{names.map((name) => (
				<CommandItem
					key={name}
					value={`${target.token}:${name}`}
					keywords={[name]}
					data-checked={current === name}
					onSelect={() => onPick(name)}
				>
					{name}
				</CommandItem>
			))}
		</CommandGroup>
	);
}

function StandardTypes({
	context,
	target,
	current,
	onPick,
}: {
	context: NetworkScope;
	target: ReferenceTarget;
	current: unknown;
	onPick: (name: string) => void;
}) {
	const standard = useQuery(
		getListFrameworkStandardTypesQueryOptions(context.framework, target.token),
	);
	const items = standard.data?.items ?? [];
	if (items.length === 0) {
		return null;
	}
	return (
		<CommandGroup heading={`Standard types (${items.length})`}>
			{items.map(({ name }) => (
				<CommandItem
					key={name}
					value={`standard:${name}`}
					keywords={[name]}
					data-checked={current === name}
					onSelect={() => onPick(name)}
				>
					{name}
				</CommandItem>
			))}
		</CommandGroup>
	);
}

// `free` offers the text searched for as a value of its own, for a reference that
// may name a component that does not exist.
export function ReferenceCommand({
	scope,
	field,
	targets,
	current,
	onPick,
	resetLabel,
	free = false,
	listed,
}: {
	scope: NetworkScope;
	field: FieldDescription;
	targets: readonly ReferenceTarget[];
	current: unknown;
	onPick: (value: string | null) => void;
	resetLabel?: string;
	free?: boolean;
	listed?: ReadonlySet<string>;
}) {
	const [search, setSearch] = useState("");
	const typed = search.trim();
	const catalogue = field.references?.also_catalogue === true;
	return (
		<Command
			className="rounded-md! p-0"
			label={`Find a name for ${field.display_name}`}
		>
			<CommandInput
				value={search}
				onValueChange={setSearch}
				placeholder={`Find ${targets.map((target) => target.componentType).join(" or ")}…`}
			/>
			<CommandList>
				<CommandEmpty>No name matches.</CommandEmpty>
				{free && typed !== "" && listed?.has(typed) !== true && (
					<CommandGroup>
						<CommandItem
							value={`free:${typed}`}
							keywords={[typed]}
							onSelect={() => onPick(typed)}
						>
							Use “{typed}”
						</CommandItem>
					</CommandGroup>
				)}
				{targets.map((target) => (
					<TargetNames
						key={target.token}
						context={scope}
						target={target}
						current={current}
						onPick={onPick}
					/>
				))}
				{catalogue &&
					targets.map((target) => (
						<StandardTypes
							key={target.token}
							context={scope}
							target={target}
							current={current}
							onPick={onPick}
						/>
					))}
				{field.required !== true && resetLabel !== undefined && (
					<>
						<CommandSeparator />
						<CommandGroup>
							<CommandItem value="reset" onSelect={() => onPick(null)}>
								{resetLabel}
							</CommandItem>
						</CommandGroup>
					</>
				)}
			</CommandList>
		</Command>
	);
}

export function referenceEditor(
	field: FieldDescription,
	targets: readonly ReferenceTarget[],
	context: EditContext,
) {
	return function ReferenceEditor({ row, close }: EditorProps) {
		const pick = (value: string | null) => {
			context.edit(row, field.name, value);
			close();
		};
		return (
			<EditorPanel title={field.display_name}>
				<ReferenceCommand
					scope={context}
					field={field}
					targets={targets}
					current={row.body[field.name]}
					onPick={pick}
					resetLabel={defaultLabel(field)}
				/>
			</EditorPanel>
		);
	};
}

export function nameEditor(context: EditContext) {
	return function NameEditor({ row, close, cell }: EditorProps) {
		const rows = useComponentRows(
			context.project,
			context.network,
			context.type,
			context.componentType,
		);
		const inUse = namesInUse(rows.filter((other) => other.key !== row.key));
		return (
			<TextEditor
				label="Name"
				initial={row.body.name}
				cell={cell}
				check={(text) => {
					const name = text.trim();
					const problem = nameProblem(name, row.body.name, inUse);
					return problem === undefined ? { value: name } : { error: problem };
				}}
				onCommit={(name) => context.rename(row, name as string)}
				close={close}
			/>
		);
	};
}
