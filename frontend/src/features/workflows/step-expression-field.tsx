import { useEffect, useState } from "react";
import { FieldControl } from "#/features/forms/field-message";
import { syntaxRefusal } from "#/lib/expressions/syntax";
import { Textarea } from "#/ui/components/textarea";

export function ExpressionField({
	id,
	value,
	onChange,
}: {
	id: string;
	value: unknown;
	onChange: (value: unknown) => void;
}) {
	const given = typeof value === "string" ? value : "";
	const [text, setText] = useState(given);
	useEffect(() => setText(given), [given]);
	// A workflow has no network at edit time, so the check reads the syntax alone.
	const refusal = text === "" ? undefined : syntaxRefusal(text, "derived");
	return (
		<FieldControl error={refusal?.message}>
			<Textarea
				id={id}
				rows={2}
				spellCheck={false}
				value={text}
				onChange={(event) => {
					setText(event.target.value);
					onChange(event.target.value);
				}}
			/>
		</FieldControl>
	);
}
