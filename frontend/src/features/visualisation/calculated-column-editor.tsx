import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useEffect, useId, useRef } from "react";
import { FloatingField } from "@/features/forms/floating-field";
import {
	type CalculatedProblem,
	isCalculated,
	parseCalculated,
} from "@/features/visualisation/calculated-columns";
import {
	CustomiseHeader,
	CustomiseOption,
	CustomiseTitle,
} from "@/features/visualisation/customise";
import type { TableColumn } from "@/features/visualisation/model";
import { Button } from "@/ui/button";
import { ChevronLeftIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { ScrollArea } from "@/ui/scroll-area";
import { Switch } from "@/ui/switch";
import { Textarea } from "@/ui/textarea";

export function CalculatedColumnEditor({
	columns,
	onApply,
	onClose,
	onHide,
}: {
	columns: readonly TableColumn[];
	onApply: (column: TableColumn) => void;
	onClose: () => void;
	onHide: () => void;
}) {
	const { t } = useLingui();
	const id = useId();
	const box = useRef<HTMLTextAreaElement>(null);
	useEffect(() => box.current?.focus(), []);
	const form = useForm({
		defaultValues: { name: "", text: "", percent: false },
		onSubmit: ({ value }) => {
			const parsed = parseCalculated(value.text, columns);
			if ("problem" in parsed) return;
			const text = value.text.trim();
			onApply({
				id: `calculated-column:${crypto.randomUUID()}`,
				name: value.name.trim() || text,
				expression: parsed.expression,
				inputs: parsed.inputs,
				unit: null,
				...(value.percent && { percent: true }),
			});
		},
	});
	const text = useStore(form.store, (state) => state.values.text);
	const parsed =
		text.trim() === "" ? undefined : parseCalculated(text, columns);
	const problem =
		parsed && "problem" in parsed ? explain(parsed.problem) : undefined;
	const usable = columns.filter((column) => !isCalculated(column));
	// Where the caret goes once an inserted column is in the box.
	const caret = useRef<number | null>(null);
	useEffect(() => {
		const field = box.current;
		if (caret.current === null || !field || field.value !== text) return;
		field.focus();
		field.setSelectionRange(caret.current, caret.current);
		caret.current = null;
	}, [text]);
	const insert = (name: string) => {
		const field = box.current;
		const at = field?.selectionStart ?? text.length;
		const end = field?.selectionEnd ?? at;
		const written = `[${name}]`;
		caret.current = at + written.length;
		form.setFieldValue("text", text.slice(0, at) + written + text.slice(end));
	};
	function explain(found: CalculatedProblem): string {
		switch (found.kind) {
			case "unknown":
				return t`This table has no column named ${found.name}.`;
			case "ambiguous":
				return t`More than one column is named ${found.name}.`;
			case "calculated":
				return t`${found.name} is calculated from columns itself; use the columns it reads.`;
			case "no-column":
				return t`Use at least one of the table's columns.`;
			default:
				return t`Write columns, numbers and + − × ÷, such as [Energy] / [Capacity].`;
		}
	}
	return (
		<form
			noValidate
			aria-label={t`Calculated from columns`}
			className="flex min-h-0 flex-1 flex-col"
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			onKeyDown={(event) => {
				if (event.key !== "Escape") return;
				event.preventDefault();
				event.stopPropagation();
				onClose();
			}}
		>
			<CustomiseHeader onHide={onHide} className="ps-2.5">
				<Button
					variant="ghost"
					size="icon"
					aria-label={t`Back to Customise`}
					onClick={onClose}
				>
					<ChevronLeftIcon />
				</Button>
				<CustomiseTitle className="ms-1">{t`Calculated from columns`}</CustomiseTitle>
			</CustomiseHeader>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-5 p-4">
					<p className="text-muted-foreground text-sm">
						{t`Uses this table's columns after they are added up, row by row. The total row uses the totals.`}
					</p>
					<FloatingField htmlFor={`${id}-name`} label={t`Name`} invalid={false}>
						<form.Field name="name">
							{(field) => (
								<Input
									id={`${id}-name`}
									className="h-11.5 rounded-lg px-3"
									autoComplete="off"
									placeholder={t`Named by its formula`}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							)}
						</form.Field>
					</FloatingField>
					<FloatingField
						htmlFor={`${id}-text`}
						label={t`Formula`}
						required
						invalid={problem !== undefined}
						below={
							problem && (
								<p role="alert" className="text-destructive text-xs">
									{problem}
								</p>
							)
						}
					>
						<form.Field name="text">
							{(field) => (
								<Textarea
									ref={box}
									id={`${id}-text`}
									className="min-h-20 rounded-lg px-3 font-mono text-sm"
									spellCheck={false}
									placeholder={t`[Energy] / [Capacity]`}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							)}
						</form.Field>
					</FloatingField>
					<div className="flex flex-col gap-1.5">
						<span className="text-muted-foreground text-xs">{t`Columns`}</span>
						<div className="flex flex-wrap gap-1.5">
							{usable.map((column) => (
								<Button
									key={column.id}
									type="button"
									variant="outline"
									size="xs"
									aria-label={t`Insert ${column.name}`}
									onClick={() => insert(column.name)}
								>
									{column.name}
								</Button>
							))}
						</div>
					</div>
					<CustomiseOption
						id={`${id}-percent`}
						icon={null}
						label={t`Show as a percentage`}
					>
						<form.Field name="percent">
							{(field) => (
								<Switch
									id={`${id}-percent`}
									checked={field.state.value}
									onCheckedChange={field.handleChange}
								/>
							)}
						</form.Field>
					</CustomiseOption>
				</div>
			</ScrollArea>
			<div className="mt-auto flex shrink-0 justify-end gap-2 border-t px-4 py-3">
				<Button type="button" variant="ghost" onClick={onClose}>
					{t`Cancel`}
				</Button>
				<Button
					type="submit"
					disabled={parsed === undefined || problem !== undefined}
				>
					{t`Apply`}
				</Button>
			</div>
		</form>
	);
}
