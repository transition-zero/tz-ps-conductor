import { useLingui } from "@lingui/react/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useEffect, useId, useState } from "react";
import { Textarea } from "@/ui/textarea";

const written = (value: WorkflowValue | undefined) =>
	value === undefined ? "" : JSON.stringify(value, null, 2);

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
	useEffect(() => {
		setText((held) => {
			try {
				return JSON.stringify(
					held.trim() === "" ? undefined : JSON.parse(held),
				) === JSON.stringify(value)
					? held
					: written(value);
			} catch {
				return held;
			}
		});
	}, [value]);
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
