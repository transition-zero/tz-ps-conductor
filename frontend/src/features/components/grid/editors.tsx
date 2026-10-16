import { useSuspenseQuery } from "@tanstack/react-query";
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
	CostCalculatorButton,
	type CostCalculatorProps,
} from "#/features/costs/cost-calculator-panel";
import { type DataGridEditorProps, editorPortalClass } from "#/lib/data-grid";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { Alert } from "#/ui/components/alert";
import { Input } from "#/ui/components/input";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "#/ui/components/input-group";
import { type DraftRow, overlayRows } from "../draft/draft";
import {
	type NetworkScope,
	ReferenceCommand,
	type ReferenceTarget,
} from "../reference-command";
import { componentRowsQueryOptions } from "../rows/component-rows";
import { useDraft } from "../use-draft";
import { isNumeric } from "./grid-fields";
import {
	defaultPlaceholder,
	nameProblem,
	namesInUse,
	parseValue,
} from "./values";

export interface EditContext extends NetworkScope {
	type: string;
	componentType: string;
	timesteps: readonly string[];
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

function defaultLabel(field: FieldDescription): string {
	return field.default === null || field.default === ""
		? "Reset to default"
		: `Reset to default (${String(field.default)})`;
}

// Enter or a click elsewhere keeps a valid edit; Escape, or an edit that does not
// parse when focus leaves, leaves the cell as it was.
export function TextEditor({
	label,
	initial,
	placeholder,
	numeric = false,
	cell,
	check,
	onCommit,
	close,
	addon,
}: {
	label: string;
	initial: string;
	placeholder?: string;
	numeric?: boolean;
	cell: EditorProps["cell"];
	check: (text: string) => { value: unknown } | { error: string };
	onCommit: (value: unknown) => void;
	close: () => void;
	// Ends the edit with `value`, whatever has been typed.
	addon?: (commit: (value: unknown) => void) => ReactNode;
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

	const commit = (value: unknown) => {
		pending.current.settled = true;
		onCommit(value);
		close();
	};

	const submit = (): boolean => {
		const checked = check(text);
		if ("error" in checked) {
			setError(checked.error);
			return false;
		}
		commit(checked.value);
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
			if (!submit()) {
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

function finiteIn(body: DraftRow["body"], name: string): number | undefined {
	const value = body[name];
	const number =
		typeof value === "number"
			? value
			: typeof value === "string" && value.trim() !== ""
				? Number(value)
				: Number.NaN;
	return Number.isFinite(number) ? number : undefined;
}

function cellCalculator(
	row: DraftRow,
	context: EditContext,
	length: FieldDescription | undefined,
): Omit<CostCalculatorProps, "field" | "current" | "onUse"> {
	return {
		framework: context.framework,
		type: context.type,
		overnightCostSet: finiteIn(row.body, "overnight_cost") !== undefined,
		...(length === undefined
			? {}
			: {
					length: {
						label: length.display_name,
						km:
							finiteIn(row.body, length.name) ?? (Number(length.default) || 0),
					},
				}),
		timesteps: context.timesteps,
	};
}

export function valueEditor(
	field: FieldDescription,
	context: EditContext,
	calculator?: { lengthField: FieldDescription | undefined },
) {
	return function ValueEditor({ row, close, cell }: EditorProps) {
		const initial = asText(row.body[field.name]);
		return (
			<TextEditor
				label={field.display_name}
				initial={initial}
				placeholder={defaultPlaceholder(field)}
				numeric={isNumeric(field)}
				cell={cell}
				check={(text) => parseValue(field, text)}
				onCommit={(value) => context.edit(row, field.name, value)}
				close={close}
				{...(calculator !== undefined && {
					addon: (commit) => (
						<CostCalculatorButton
							{...cellCalculator(row, context, calculator.lengthField)}
							field={field}
							current={initial}
							popupClassName={editorPortalClass}
							onUse={commit}
						/>
					),
				})}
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
