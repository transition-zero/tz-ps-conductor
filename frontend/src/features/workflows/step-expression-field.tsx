import { syntaxRefusal } from "@tz-ps-conductor/sdk/expressions/syntax";
import { useEffect, useState } from "react";
import { FieldControl } from "#/features/forms/field-message";
import { ConstraintEditor } from "#/features/networks/constraint-editor";
import { Textarea } from "#/ui/components/textarea";

export function ExpressionField({
	id,
	framework,
	value,
	onChange,
}: {
	id: string;
	// The framework the suggestions come from, which is the one a network variable of the
	// workflow names. A workflow with no network variable gets a text box alone.
	framework: string | undefined;
	value: unknown;
	onChange: (value: unknown) => void;
}) {
	const given = typeof value === "string" ? value : "";
	const [text, setText] = useState(given);
	useEffect(() => setText(given), [given]);
	// A workflow has no network at edit time, so the check reads the syntax alone, and the
	// values a component holds are the one suggestion the editor leaves out.
	const refusal = text === "" ? undefined : syntaxRefusal(text, "derived");
	const change = (next: string) => {
		setText(next);
		onChange(next);
	};
	return (
		<FieldControl error={refusal?.message}>
			{framework === undefined ? (
				<Textarea
					id={id}
					rows={2}
					spellCheck={false}
					value={text}
					onChange={(event) => change(event.target.value)}
				/>
			) : (
				<ConstraintEditor
					id={id}
					framework={framework}
					mode="derived"
					vocabulary={[]}
					value={text}
					onChange={change}
					onBlur={() => undefined}
				/>
			)}
		</FieldControl>
	);
}
