import type { NetworkFileFormat } from "@tz-ps-composer/sdk/generated/model/networkFileFormat";
import { FieldControl } from "#/features/forms/field-message";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";

export function FormatSelect({
	id,
	formats,
	value,
	error,
	onChange,
	onBlur,
}: {
	id: string;
	formats: readonly NetworkFileFormat[];
	value: string | undefined;
	error?: string;
	onChange: (format: string | undefined) => void;
	onBlur?: () => void;
}) {
	const items = formats.map(({ format, title }) => ({
		value: format,
		label: title,
	}));
	return (
		<Select
			value={value ?? null}
			onValueChange={(next) => onChange(next ?? undefined)}
			items={items}
		>
			<FieldControl error={error}>
				<SelectTrigger id={id} className="w-full" onBlur={onBlur}>
					<SelectValue placeholder="Select a format" />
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
	);
}
