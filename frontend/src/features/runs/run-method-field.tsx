import type { NetworkMethod } from "@tz-ps-conductor/sdk/generated/model/networkMethod";
import type { RunMethod } from "@tz-ps-conductor/sdk/generated/model/runMethod";
import { useId } from "react";
import { FieldControl } from "#/features/forms/field-message";
import { Field, FieldLabel } from "#/ui/components/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { useHelp } from "./solve-options-fields";

/** Why `method` cannot run on the version `availability` was judged on, if it cannot. */
export function methodRefusal(
	method: RunMethod | undefined,
	availability: readonly NetworkMethod[] | undefined,
): string | undefined {
	const judged = availability?.find((each) => each.name === method?.name);
	return judged === undefined || judged.is_available
		? undefined
		: judged.detail;
}

export function RunMethodField({
	methods,
	method,
	refusal,
	disabled,
	onChange,
}: {
	methods: readonly RunMethod[];
	method: RunMethod;
	refusal: string | undefined;
	disabled: boolean;
	onChange: (name: string) => void;
}) {
	const id = useId();
	const help = useHelp("Method", method.description);
	const items = methods.map(({ name, label }) => ({ value: name, label }));
	return (
		<Field className="gap-1.5">
			<div className="flex items-center gap-1">
				<FieldLabel htmlFor={id}>Method</FieldLabel>
				{help.button}
			</div>
			<Select
				value={method.name}
				disabled={disabled}
				onValueChange={(next) => {
					if (next !== null) {
						onChange(next);
					}
				}}
				items={items}
			>
				<FieldControl warning={refusal}>
					<SelectTrigger id={id} className="w-full">
						<SelectValue />
					</SelectTrigger>
				</FieldControl>
				<SelectContent>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{help.note}
		</Field>
	);
}
