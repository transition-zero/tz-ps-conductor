import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useState } from "react";

// An item as written, a year with no grouping: 2030, not 2,030.
const written = (item: WorkflowValue) =>
	typeof item === "string" ? item : JSON.stringify(item);

import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";

const NUMBERS = new Set(["number", "integer", "unknown"]);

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

/** A list as one chip per item, and a box that adds one on Enter or a comma. */
export function WorkflowListItems({
	label,
	items,
	itemType,
	onChange,
}: {
	label: string;
	items: readonly WorkflowValue[];
	itemType: WorkflowStepValueType | undefined;
	onChange: (items: WorkflowValue[]) => void;
}) {
	const { t } = useLingui();
	const [adding, setAdding] = useState("");
	const isNumber = itemType === undefined || NUMBERS.has(itemType.kind);
	const add = () => {
		const text = adding.trim();
		if (text === "") return;
		const number = Number(text);
		onChange([...items, isNumber && Number.isFinite(number) ? number : text]);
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
			<Input
				aria-label={t`Add to ${label}`}
				value={adding}
				placeholder={t`Add an item`}
				inputMode={isNumber ? "decimal" : undefined}
				onChange={(event) => setAdding(event.target.value)}
				onBlur={add}
				onKeyDown={(event) => {
					if (event.key !== "Enter" && event.key !== ",") return;
					event.preventDefault();
					add();
				}}
			/>
		</div>
	);
}
