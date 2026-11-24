import { useSuspenseQuery } from "@tanstack/react-query";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { cn } from "cn";
import {
	type ChangeEvent,
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	cellsOf,
	type DataGridEditorProps,
	editorPortalClass,
	type PastedCell,
} from "#/lib/data-grid";
import { Alert } from "#/ui/components/alert";
import { Input } from "#/ui/components/input";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "#/ui/components/input-group";
import { type DraftRow, overlayRows } from "../draft/draft";
import {
	type FieldHelper,
	FieldHelperButton,
	helpersFor,
} from "../field-helper";
import { type NetworkScope, ReferenceCommand } from "../reference-command";
import { componentRowsWithOutputsQueryOptions } from "../rows/component-rows";
import { useDraft } from "../use-draft";
import { isNumeric, referenceTargets } from "./grid-fields";
import { useEditScope } from "./grid-scope";
import {
	defaultPlaceholder,
	hasShownDefault,
	nameProblem,
	namesInUse,
	parseValue,
} from "./values";

export interface EditContext extends NetworkScope {
	type: string;
	componentType: string;
	helpers: readonly FieldHelper[];
	edit: (row: DraftRow, field: string, value: unknown) => void;
	rename: (row: DraftRow, name: string) => void;
	writeCells: (cells: readonly PastedCell[]) => void;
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

function defaultLabel(field: FieldDescription): string {
	return hasShownDefault(field)
		? `Reset to default (${String(field.default)})`
		: "Reset to default";
}

// Enter or a click elsewhere keeps a valid edit; Escape, or an edit that does not
// parse when focus leaves, leaves the cell as it was.
export function TextEditor({
	label,
	initial,
	typed,
	caretIn,
	placeholder,
	numeric = false,
	cell,
	check,
	onCommit,
	close,
	addon,
	onCommitAll,
}: {
	label: string;
	initial: string;
	typed?: string;
	caretIn?: EditorProps["caretIn"];
	placeholder?: string;
	numeric?: boolean;
	cell: EditorProps["cell"];
	check: (text: string) => { value: unknown } | { error: string };
	onCommit: (value: unknown) => void;
	close: () => void;
	// Ends the edit with `value`, whatever has been typed.
	addon?: (commit: (value: unknown) => void) => ReactNode;
	// Takes a Ctrl/Cmd+Enter in place of `onCommit`, once the text checks.
	onCommitAll?: (text: string, value: unknown) => void;
}) {
	const [text, setText] = useState(typed ?? initial);
	const [error, setError] = useState<string>();
	const input = useRef<HTMLInputElement>(null);
	// Read on unmount, which a click elsewhere causes without a blur.
	const pending = useRef({ text: typed ?? initial, settled: false });
	const latest = useRef({ check, onCommit });
	latest.current = { check, onCommit };

	// Read once: the grid re-renders an open editor, and a later read has forgotten the
	// double-click, which would select everything typed so far.
	const [caret] = useState(() =>
		typed === undefined ? caretIn?.(initial) : undefined,
	);
	useLayoutEffect(() => {
		const element = input.current;
		element?.focus();
		if (element === null) {
			return;
		}
		if (typed !== undefined) {
			element.setSelectionRange(typed.length, typed.length);
		} else if (caret === undefined) {
			element.select();
		} else {
			element.setSelectionRange(caret, caret);
			// The browser would otherwise leave a long value scrolled to its end.
			const length = Math.max(element.value.length, 1);
			element.scrollLeft = Math.max(
				0,
				(element.scrollWidth * caret) / length - element.clientWidth / 2,
			);
		}
	}, [typed, caret]);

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

	const commit = (value: unknown) => {
		pending.current.settled = true;
		onCommit(value);
		close();
	};

	const submit = (all: boolean): boolean => {
		const checked = check(text);
		if ("error" in checked) {
			setError(checked.error);
			return false;
		}
		if (all && onCommitAll !== undefined) {
			pending.current.settled = true;
			onCommitAll(text, checked.value);
			close();
		} else {
			commit(checked.value);
		}
		return true;
	};

	const inputProps = {
		ref: input,
		value: text,
		placeholder,
		"aria-label": label,
		"aria-invalid": error !== undefined,
		onChange: (event: ChangeEvent<HTMLInputElement>) => {
			setText(event.target.value);
			pending.current.text = event.target.value;
			setError(undefined);
		},
		onKeyDownCapture: (event: KeyboardEvent<HTMLInputElement>) => {
			if (event.key === "Escape") {
				pending.current.settled = true;
			}
		},
		onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
			if (event.key !== "Enter") {
				return;
			}
			// AG Grid's popup wrapper ends the edit on any Enter that reaches it.
			if (event.nativeEvent.isComposing) {
				event.stopPropagation();
				return;
			}
			event.preventDefault();
			if (!submit(event.ctrlKey || event.metaKey)) {
				event.stopPropagation();
			}
		},
	};
	const height = Math.max(cell.height, 32);

	return (
		<div style={{ width: cell.width }}>
			{addon === undefined ? (
				<Input
					{...inputProps}
					style={{ height }}
					className={cn(
						"rounded-none bg-background shadow-none dark:bg-background",
						numeric && "text-end tabular-nums",
					)}
				/>
			) : (
				<InputGroup
					style={{ height }}
					className="rounded-none bg-background dark:bg-background"
				>
					<InputGroupInput
						{...inputProps}
						className={cn("h-full", numeric && "text-end tabular-nums")}
					/>
					<InputGroupAddon align="inline-end">{addon(commit)}</InputGroupAddon>
				</InputGroup>
			)}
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

export function ValueEditor({
	row,
	colId,
	close,
	cell,
	range,
	typed,
	caretIn,
}: EditorProps) {
	const { fields, context, field } = useEditScope(colId);
	if (field === undefined) {
		return null;
	}
	const helpers = helpersFor(context.helpers, field, context.type);
	const initial = asText(row.body[field.name]);
	return (
		<TextEditor
			label={field.display_name}
			initial={initial}
			typed={typed}
			caretIn={caretIn}
			placeholder={defaultPlaceholder(field)}
			numeric={isNumeric(field)}
			cell={cell}
			check={(text) => parseValue(field, text)}
			onCommit={(value) => context.edit(row, field.name, value)}
			onCommitAll={(text, value) =>
				range === undefined
					? context.edit(row, field.name, value)
					: context.writeCells(cellsOf(range, () => text))
			}
			close={close}
			{...(helpers.length > 0 && {
				addon: (commit) =>
					helpers.map((helper) => (
						<FieldHelperButton
							key={helper.label}
							helper={helper}
							context={{
								project: context.project,
								network: context.network,
								framework: context.framework,
								type: context.type,
								fields,
								values: row.body,
							}}
							field={field}
							current={initial}
							popupClassName={editorPortalClass}
							onUse={commit}
						/>
					)),
			})}
		/>
	);
}

export function ReferenceEditor({ row, colId, close }: EditorProps) {
	const { context, field } = useEditScope(colId);
	if (field === undefined) {
		return null;
	}
	const pick = (value: string | null) => {
		context.edit(row, field.name, value);
		close();
	};
	return (
		<EditorPanel title={field.display_name}>
			<ReferenceCommand
				scope={context}
				field={field}
				targets={referenceTargets(field.references, context.tokens)}
				current={row.body[field.name]}
				onPick={pick}
				resetLabel={defaultLabel(field)}
			/>
		</EditorPanel>
	);
}

export function NameEditor({
	row,
	colId,
	close,
	cell,
	typed,
	caretIn,
}: EditorProps) {
	const { context } = useEditScope(colId);
	const { data } = useSuspenseQuery(
		componentRowsWithOutputsQueryOptions(
			context.project,
			context.network,
			context.type,
		),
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
			typed={typed}
			caretIn={caretIn}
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
}
