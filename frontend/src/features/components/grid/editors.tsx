import { useSuspenseQuery } from "@tanstack/react-query";
import { cn } from "cn";
import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { DataGridEditorProps } from "#/lib/data-grid";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { Alert } from "#/ui/components/alert";
import {
	Command,
	CommandGroup,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "#/ui/components/command";
import { Input } from "#/ui/components/input";
import { type DraftRow, overlayRows } from "../draft/draft";
import {
	type NetworkScope,
	ReferenceCommand,
	type ReferenceTarget,
} from "../reference-command";
import { componentRowsQueryOptions } from "../rows/component-rows";
import { useDraft } from "../use-draft";
import { isNumeric } from "./grid-fields";
import { nameProblem, namesInUse, parseValue } from "./values";

export interface EditContext extends NetworkScope {
	type: string;
	componentType: string;
	edit: (row: DraftRow, field: string, value: unknown) => void;
	rename: (row: DraftRow, name: string) => void;
}

type EditorProps = DataGridEditorProps<DraftRow>;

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

function defaultLabel(field: FieldDescription): string {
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
				<Alert
					variant="destructive"
					className="mt-1 w-max max-w-64 rounded-md bg-popover px-2 py-1 text-xs shadow-md"
				>
					{error}
				</Alert>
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
				numeric={isNumeric(field)}
				cell={cell}
				check={(text) => parseValue(field, text)}
				onCommit={(value) => context.edit(row, field.name, value)}
				close={close}
			/>
		);
	};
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
		const { data } = useSuspenseQuery(
			componentRowsQueryOptions(context.project, context.network, context.type),
		);
		const draft = useDraft(context.project, context.network);
		const rows = overlayRows(
			draft,
			context.type,
			context.componentType,
			data.items,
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
