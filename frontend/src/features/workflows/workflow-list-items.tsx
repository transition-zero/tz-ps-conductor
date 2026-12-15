import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useId, useState } from "react";
import { readScalar } from "@/features/workflows/values";
import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";

const NUMBERS = new Set(["number", "integer"]);

// An item as written, a year with no grouping: 2030, not 2,030.
const written = (item: WorkflowValue) =>
	typeof item === "string" ? item : JSON.stringify(item);

// A list may hold one value twice, so each copy is keyed by its value and its count.
function keyItems(items: readonly WorkflowValue[]) {
	const seen = new Map<string, number>();
	return items.map((item, at) => {
		const text = JSON.stringify(item);
		const count = seen.get(text) ?? 0;
		seen.set(text, count + 1);
		return { item, at, key: `${text}#${count}` };
	});
}

export function WorkflowListItems({
	label,
	items,
	itemType,
	describedBy,
	onChange,
}: {
	label: string;
	describedBy?: string;
	items: readonly WorkflowValue[];
	itemType: WorkflowStepValueType | undefined;
	onChange: (items: WorkflowValue[]) => void;
}) {
	const { t } = useLingui();
	const problemId = useId();
	const [adding, setAdding] = useState("");
	const [problem, setProblem] = useState(false);
	const kind = itemType?.kind;
	const isNumber = kind !== undefined && NUMBERS.has(kind);
	const choices =
		kind === "boolean"
			? [
					{ key: "yes", label: t`yes`, value: true },
					{ key: "no", label: t`no`, value: false },
				]
			: kind === "enum"
				? (itemType?.allowed_values ?? []).map((choice) => ({
						key: choice,
						label: choice,
						value: choice as WorkflowValue,
					}))
				: undefined;
	const add = () => {
		const text = adding.trim();
		if (text === "") return;
		const number = Number(text);
		if (isNumber && !Number.isFinite(number)) return setProblem(true);
		onChange([
			...items,
			isNumber
				? kind === "integer"
					? Math.trunc(number)
					: number
				: kind === undefined || kind === "unknown"
					? readScalar(text)
					: kind === "string"
						? adding
						: text,
		]);
		setAdding("");
	};
	return (
		<div className="grid gap-1.5">
			{items.length > 0 && (
				<ul aria-label={label} className="flex flex-wrap gap-1">
					{keyItems(items).map(({ item, at: index, key }) => (
						<li
							key={key}
							className="inline-flex h-6 items-center gap-0.5 rounded-md border border-border-strong bg-card ps-1.5 text-xs"
						>
							{written(item)}
							<Button
								variant="ghost"
								size="icon-xs"
								aria-label={t`Remove ${written(item)} from ${label}`}
								onClick={() => onChange(items.filter((_, at) => at !== index))}
							>
								<XIcon />
							</Button>
						</li>
					))}
				</ul>
			)}
			{choices === undefined ? (
				<Input
					aria-label={t`Add to ${label}`}
					aria-invalid={problem || describedBy !== undefined || undefined}
					aria-describedby={
						[problem ? problemId : undefined, describedBy]
							.filter((each) => each !== undefined)
							.join(" ") || undefined
					}
					value={adding}
					placeholder={t`Add an item`}
					inputMode={isNumber ? "decimal" : undefined}
					onChange={(event) => {
						setAdding(event.target.value);
						setProblem(false);
					}}
					onBlur={add}
					onKeyDown={(event) => {
						if (
							(event.key !== "Enter" && !(isNumber && event.key === ",")) ||
							event.nativeEvent.isComposing
						)
							return;
						event.preventDefault();
						add();
					}}
				/>
			) : (
				<Select
					value={null}
					items={choices.map((choice) => ({
						value: choice.key,
						label: choice.label,
					}))}
					onValueChange={(key) => {
						const chosen = choices.find((choice) => choice.key === key);
						if (chosen !== undefined) onChange([...items, chosen.value]);
					}}
				>
					<SelectTrigger
						aria-label={t`Add to ${label}`}
						aria-invalid={describedBy !== undefined || undefined}
						aria-describedby={describedBy}
						className="w-full"
					>
						<span className="text-foreground-faint">{t`Add an item`}</span>
					</SelectTrigger>
					<SelectContent>
						{choices.map((choice) => (
							<SelectItem key={choice.key} value={choice.key}>
								{choice.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			)}
			{problem && (
				<p id={problemId} className="text-xs text-destructive">
					{t`Enter a number.`}
				</p>
			)}
		</div>
	);
}
