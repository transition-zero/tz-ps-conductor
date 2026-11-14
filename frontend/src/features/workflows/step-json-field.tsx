import { useEffect, useState } from "react";
import { FieldControl } from "#/features/forms/field-message";
import { Textarea } from "#/ui/components/textarea";

const NOT_JSON = "This is not JSON.";

export function JsonField({
	id,
	value,
	onChange,
}: {
	id: string;
	value: unknown;
	onChange: (value: unknown) => void;
}) {
	const given =
		value === null || value === undefined ? "" : JSON.stringify(value);
	const [text, setText] = useState(given);
	const [isRefused, setRefused] = useState(false);
	useEffect(() => {
		setText(given);
		// A value from outside replaces the text, so an earlier refusal is not its own.
		setRefused(false);
	}, [given]);
	return (
		<FieldControl error={isRefused ? NOT_JSON : undefined}>
			<Textarea
				id={id}
				rows={2}
				spellCheck={false}
				value={text}
				onChange={(event) => read(event.target.value)}
			/>
		</FieldControl>
	);

	function read(written: string) {
		setText(written);
		if (written === "") {
			setRefused(false);
			onChange(null);
			return;
		}
		try {
			const held: unknown = JSON.parse(written);
			setRefused(false);
			onChange(held);
		} catch {
			setRefused(true);
		}
	}
}
