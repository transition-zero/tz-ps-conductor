import { useQueries, useQuery } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { DataGridEditorProps } from "#/lib/data-grid";
import type { ComponentBody } from "#/sdk/generated/model/componentBody";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { getListFrameworkStandardTypesQueryOptions } from "#/sdk/generated/registry/registry";
import { Button } from "#/ui/components/button";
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

export function defaultLabel(field: FieldDescription): string {
	return field.default === null || field.default === ""
		? "Reset to default"
		: `Reset to default (${String(field.default)})`;
}

function TextEditor({
	label,
	initial,
	suffix,
	check,
	onCommit,
}: {
	label: string;
	initial: string;
	suffix?: string | null;
	check: (text: string) => { value: unknown } | { error: string };
	onCommit: (value: unknown) => void;
}) {
	const [text, setText] = useState(initial);
	const [error, setError] = useState<string>();
	const input = useRef<HTMLInputElement>(null);

	useLayoutEffect(() => {
		input.current?.focus();
		input.current?.select();
	}, []);

	const submit = () => {
		const checked = check(text);
		if ("error" in checked) {
			setError(checked.error);
		} else {
			onCommit(checked.value);
		}
	};

	return (
		<>
			<div className="flex items-center gap-2">
				<Input
					ref={input}
					value={text}
					aria-label={label}
					aria-invalid={error !== undefined}
					onChange={(event) => {
						setText(event.target.value);
						setError(undefined);
					}}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							event.preventDefault();
							submit();
						}
					}}
					className="h-8"
				/>
				{suffix && (
					<span className="shrink-0 text-muted-foreground text-xs">
						{suffix}
					</span>
				)}
			</div>
			{error !== undefined && (
				<p role="alert" className="px-1 text-destructive text-xs">
					{error}
				</p>
			)}
		</>
	);
}

function asText(value: unknown): string {
	return value === null || value === undefined ? "" : String(value);
}

export function valueEditor(field: FieldDescription, context: EditContext) {
	return function ValueEditor({ row, close }: EditorProps) {
		const commit = (value: unknown) => {
			context.edit(row, field.name, value);
			close();
		};
		if (field.value_type === "bool") {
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
						</CommandList>
					</Command>
					<ResetButton field={field} onReset={() => commit(null)} />
				</EditorPanel>
			);
		}
		return (
			<EditorPanel title={editorTitle(field)}>
				<TextEditor
					label={field.display_name}
					initial={asText(row.body[field.name])}
					suffix={field.unit}
					check={(text) => parseValue(field, text)}
					onCommit={commit}
				/>
				<ResetButton field={field} onReset={() => commit(null)} />
			</EditorPanel>
		);
	};
}

function ResetButton({
	field,
	onReset,
}: {
	field: FieldDescription;
	onReset: () => void;
}) {
	if (field.required === true) {
		return null;
	}
	return (
		<>
			<Button
				variant="ghost"
				size="sm"
				className="justify-start"
				onClick={onReset}
			>
				{defaultLabel(field)}
			</Button>
			<p className="px-1 text-muted-foreground text-xs">
				Delete the value, or type to set one.
			</p>
		</>
	);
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
	return function NameEditor({ row, close }: EditorProps) {
		const rows = useComponentRows(
			context.project,
			context.network,
			context.type,
			context.componentType,
		);
		const inUse = namesInUse(rows.filter((other) => other.key !== row.key));
		return (
			<EditorPanel title="Name">
				<TextEditor
					label="Name"
					initial={row.body.name}
					check={(text) => {
						const name = text.trim();
						const problem = nameProblem(name, row.body.name, inUse);
						return problem === undefined ? { value: name } : { error: problem };
					}}
					onCommit={(name) => {
						context.rename(row, name as string);
						close();
					}}
				/>
			</EditorPanel>
		);
	};
}
