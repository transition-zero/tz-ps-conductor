import {
	InfoIcon,
	WarningCircleIcon,
	WarningIcon,
} from "@phosphor-icons/react";
import { cn } from "cn";
import { type ComponentProps, type ReactNode, useId } from "react";
import { FieldDescription, FieldError } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import { isUntrimmed } from "./names";

export interface FieldMessages {
	error?: string;
	warning?: string;
	value?: string;
	description?: string;
}

// The line under a field always takes its height, so a message appearing or
// changing does not move the rest of the form; a `compact` one takes none until it
// has a message.
export function FieldMessage({
	compact = false,
	...messages
}: FieldMessages & { compact?: boolean }) {
	const message = messageOf(messages);
	if (compact && message === null) {
		return null;
	}
	return (
		<div className={compact ? "text-sm" : "min-h-5 text-sm"}>{message}</div>
	);
}

const TRIM_WARNING = "The spaces at the start and end will be removed.";

/** An input that shows its error or warning on itself, not on a line below: a red or
 * amber border, and an icon at its end whose tooltip holds the message. The message is
 * also the input's accessible description, so a screen reader hears it. */
export function MessageInput({
	error,
	warning,
	className,
	...props
}: ComponentProps<typeof Input> & {
	error?: string;
	warning?: string;
}) {
	const id = useId();
	const value = typeof props.value === "string" ? props.value : undefined;
	const shownWarning =
		warning ??
		(value !== undefined && isUntrimmed(value) ? TRIM_WARNING : undefined);
	const message = error ?? shownWarning;
	const Icon = error !== undefined ? WarningCircleIcon : WarningIcon;
	return (
		<div className="relative">
			<Input
				{...props}
				aria-invalid={error !== undefined}
				aria-describedby={message === undefined ? undefined : id}
				className={cn(
					message !== undefined && "pe-9",
					error === undefined &&
						shownWarning !== undefined &&
						"border-warning focus-visible:border-warning focus-visible:ring-warning/30",
					className,
				)}
			/>
			{message !== undefined && (
				<>
					<span id={id} className="sr-only">
						{message}
					</span>
					<Tooltip>
						<TooltipTrigger
							render={<button type="button" aria-hidden tabIndex={-1} />}
							className={cn(
								"absolute inset-y-0 end-0 flex items-center px-2.5",
								error !== undefined ? "text-destructive" : "text-warning",
							)}
						>
							<Icon weight="fill" className="size-4" />
						</TooltipTrigger>
						<TooltipContent className="max-w-64">{message}</TooltipContent>
					</Tooltip>
				</>
			)}
		</div>
	);
}

export function messageOf({
	error,
	warning,
	value,
	description,
}: FieldMessages): ReactNode {
	if (error !== undefined) {
		return (
			<FieldError className="animate-in duration-150 fade-in-0">
				{error}
			</FieldError>
		);
	}
	if (warning !== undefined) {
		return (
			<p className="animate-in text-warning duration-150 fade-in-0">
				{warning}
			</p>
		);
	}
	if (value !== undefined && isUntrimmed(value)) {
		return <TrimWarning value={value} />;
	}
	return description === undefined ? null : (
		<FieldDescription>{description}</FieldDescription>
	);
}

function TrimWarning({ value }: { value: string }) {
	return (
		<p className="flex animate-in items-center gap-1 text-warning duration-150 fade-in-0">
			<WarningIcon aria-hidden className="size-4 shrink-0" />
			{TRIM_WARNING}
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
