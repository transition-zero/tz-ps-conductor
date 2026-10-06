import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { DataGridEditorProps } from "#/lib/data-grid";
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
import { type DraftRow, emptyDraft, overlayRows } from "../draft/draft";
import {
	componentRowsQueryOptions,
	useComponentRows,
} from "../rows/component-rows";
import { useDraft } from "../use-draft";
import { nameProblem, parseValue } from "./values";

export interface EditContext {
	project: string;
	network: string;
	framework: string;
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

function defaultLabel(field: FieldDescription): string {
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

function TargetNames({
	context,
	target,
	current,
	onPick,
}: {
	context: EditContext;
	target: ReferenceTarget;
	current: unknown;
	onPick: (name: string) => void;
}) {
	const rows = useQuery(
		componentRowsQueryOptions(context.project, context.network, target.token),
	);
	const draft = useDraft(context.project, context.network) ?? NO_DRAFT;
	if (rows.data === undefined) {
		return (
			<CommandGroup heading={target.componentType}>
				<p className="px-2 py-1.5 text-muted-foreground text-xs">
					{rows.isError ? "Names could not be loaded." : "Loading…"}
				</p>
			</CommandGroup>
		);
	}
	const names = overlayRows(
		draft,
		target.token,
		target.componentType,
		rows.data.items,
	)
		.filter((row) => row.status !== "deleted")
		.map((row) => row.body.name)
		.sort((a, b) => a.localeCompare(b));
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
	context: EditContext;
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

export function referenceEditor(
	field: FieldDescription,
	targets: readonly ReferenceTarget[],
	context: EditContext,
) {
	const catalogue = field.references?.also_catalogue === true;
	return function ReferenceEditor({ row, close }: EditorProps) {
		const current = row.body[field.name];
		const pick = (value: string | null) => {
			context.edit(row, field.name, value);
			close();
		};
		return (
			<EditorPanel title={field.display_name}>
				<Command className="rounded-md! p-0">
					<CommandInput
						placeholder={`Find ${targets.map((target) => target.componentType).join(" or ")}…`}
						aria-label={`Find a name for ${field.display_name}`}
					/>
					<CommandList>
						<CommandEmpty>No name matches.</CommandEmpty>
						{targets.map((target) => (
							<TargetNames
								key={target.token}
								context={context}
								target={target}
								current={current}
								onPick={pick}
							/>
						))}
						{catalogue &&
							targets.map((target) => (
								<StandardTypes
									key={target.token}
									context={context}
									target={target}
									current={current}
									onPick={pick}
								/>
							))}
						{field.required !== true && (
							<>
								<CommandSeparator />
								<CommandGroup>
									<CommandItem value="reset" onSelect={() => pick(null)}>
										{defaultLabel(field)}
									</CommandItem>
								</CommandGroup>
							</>
						)}
					</CommandList>
				</Command>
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
		// A saved name a rename gave up stays taken, so a create can never share an
		// entry key with a renamed component.
		const inUse = new Set(
			rows
				.filter((other) => other.key !== row.key)
				.flatMap((other) => [other.body.name, other.saved?.name ?? other.key]),
		);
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
