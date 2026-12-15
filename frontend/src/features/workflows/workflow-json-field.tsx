import { useLingui } from "@lingui/react/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useId, useState } from "react";
import { Textarea } from "@/ui/textarea";

const written = (value: WorkflowValue | undefined) =>
	value === undefined ? "" : JSON.stringify(value, null, 2);

// Null when the text does not parse, which no value's `JSON.stringify` returns.
const readBack = (text: string) => {
	try {
		return JSON.stringify(text.trim() === "" ? undefined : JSON.parse(text));
	} catch {
		return null;
	}
};

/** Any other value, as JSON: written while it parses, an empty box unsets it. */
export function WorkflowJsonField({
	id,
	label,
	describedBy,
	value,
	onChange,
}: {
	id?: string;
	label: string;
	describedBy?: string;
	value: WorkflowValue | undefined;
	onChange: (value: WorkflowValue | undefined) => void;
}) {
	const { t } = useLingui();
	const problemId = useId();
	const [text, setText] = useState(() => written(value));
	const [isValid, setIsValid] = useState(true);
	const current = JSON.stringify(value);
	const [seen, setSeen] = useState(current);
	if (seen !== current) {
		setSeen(current);
		if (readBack(text) !== current) {
			setText(written(value));
			setIsValid(true);
		}
	}
	return (
		<div className="grid gap-1">
			<Textarea
				id={id}
				aria-label={label}
				aria-invalid={!isValid || describedBy !== undefined || undefined}
				aria-describedby={
					[isValid ? undefined : problemId, describedBy]
						.filter((each) => each !== undefined)
						.join(" ") || undefined
				}
				value={text}
				spellCheck={false}
				className="font-mono text-sm"
				onChange={(event) => {
					const next = event.target.value;
					setText(next);
					if (next.trim() === "") {
						setIsValid(true);
						onChange(undefined);
						return;
					}
					try {
						const parsed = JSON.parse(next) as WorkflowValue;
						setIsValid(true);
						onChange(parsed);
					} catch {
						setIsValid(false);
					}
				}}
			/>
			{!isValid && (
				<p id={problemId} className="text-xs text-destructive">
					{t`This is not valid JSON.`}
				</p>
			)}
		</div>
	);
}
