import { InfoIcon, WarningIcon } from "@phosphor-icons/react";
import { FieldDescription, FieldError } from "#/ui/components/field";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import { isUntrimmed } from "./names";

// The line under a field always takes its height, so a message appearing or
// changing does not move the rest of the form; a `compact` one takes none until it
// has a message.
export function FieldMessage({
	error,
	warning,
	value,
	description,
	compact = false,
}: {
	error?: string;
	warning?: string;
	value?: string;
	description?: string;
	compact?: boolean;
}) {
	const empty =
		error === undefined &&
		warning === undefined &&
		(value === undefined || !isUntrimmed(value)) &&
		description === undefined;
	if (compact && empty) {
		return null;
	}
	return (
		<div className={compact ? "text-sm" : "min-h-5 text-sm"}>
			{error !== undefined ? (
				<FieldError className="animate-in duration-150 fade-in-0">
					{error}
				</FieldError>
			) : warning !== undefined ? (
				<p className="animate-in text-warning duration-150 fade-in-0">
					{warning}
				</p>
			) : value !== undefined && isUntrimmed(value) ? (
				<TrimWarning value={value} />
			) : (
				description !== undefined && (
					<FieldDescription>{description}</FieldDescription>
				)
			)}
		</div>
	);
}

function TrimWarning({ value }: { value: string }) {
	return (
		<p className="flex animate-in items-center gap-1 text-warning duration-150 fade-in-0">
			<WarningIcon aria-hidden className="size-4 shrink-0" />
			The spaces at the start and end will be removed.
			<Tooltip>
				<TooltipTrigger
					render={<button type="button" aria-label="What is saved" />}
					className="inline-flex text-muted-foreground hover:text-foreground"
				>
					<InfoIcon className="size-4" />
				</TooltipTrigger>
				<TooltipContent className="max-w-64">
					This cannot start or end with a space, so it is saved as “
					{value.trim()}”.
				</TooltipContent>
			</Tooltip>
		</p>
	);
}
