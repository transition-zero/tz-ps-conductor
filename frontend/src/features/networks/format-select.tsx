import type { NetworkFileFormat } from "@tz-ps-conductor/sdk/generated/model/networkFileFormat";
import { FieldControl } from "#/features/forms/field-message";
import { Alert, AlertAction, AlertTitle } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { FORMATS_NOT_READ } from "./network-import";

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

export function FormatsNotRead({
	isRetrying,
	onRetry,
}: {
	isRetrying: boolean;
	onRetry: () => void;
}) {
	return (
		<Alert variant="destructive">
			<AlertTitle>{FORMATS_NOT_READ}</AlertTitle>
			<AlertAction>
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={isRetrying}
					onClick={onRetry}
				>
					Try again
				</Button>
			</AlertAction>
		</Alert>
	);
}
