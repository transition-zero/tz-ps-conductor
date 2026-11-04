import { WarningCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import {
	type ComponentProps,
	cloneElement,
	type ReactElement,
	useEffect,
	useId,
	useState,
} from "react";
import { FieldDescription } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import { useKeyboardFocusWithin } from "#/ui/hooks/use-keyboard-focus";
import { isUntrimmed } from "./names";

export interface FieldMessages {
	error?: string;
	warning?: string;
	// A text value is warned about when it starts or ends with a space.
	value?: string;
}

const TRIM_WARNING = "The spaces at the start and end will be removed.";

function messageText({
	error,
	warning,
	value,
}: FieldMessages): string | undefined {
	return (
		error ??
		warning ??
		(value !== undefined && isUntrimmed(value) ? TRIM_WARNING : undefined)
	);
}

/** Help text under a field. A field's error or warning is shown on its control, by
 * `FieldControl`, never here. */
export function FieldMessage({ description }: { description?: string }) {
	return description === undefined ? null : (
		<FieldDescription>{description}</FieldDescription>
	);
}

interface ControlProps {
	className?: string;
	"aria-invalid"?: boolean | "true" | "false";
	"aria-describedby"?: string;
}

// Where the icon sits: at the end of a one-line control, past a select's chevron, or
// in the top corner of a tall one.
type IconPlace = "end" | "top-end";

const PLACE: Record<IconPlace, string> = {
	end: "inset-y-0 end-0 items-center px-2.5",
	"top-end": "top-2 end-2 items-start",
};

/** Shows a field's error or warning on its control, not on a line below: a red or
 * amber border, and an icon whose tooltip holds the message, shown on hovering the
 * icon or while the control has keyboard focus. The message is also the
 * control's accessible description, and its live region announces it on appearing,
 * since a refused submit moves no focus. The one child is the
 * control; it must pass `className` and the `aria-*` props to its element. */
export function FieldControl({
	error,
	warning,
	value,
	place = "end",
	children,
}: FieldMessages & {
	place?: IconPlace;
	children: ReactElement<ControlProps>;
}) {
	const id = useId();
	const iconId = useId();
	const [hovered, setHovered] = useState(false);
	const keyboard = useKeyboardFocusWithin();
	const own = children.props;
	const message = messageText({ error, warning, value });
	// The icon unmounts under the pointer with no mouse leave.
	useEffect(() => {
		if (message === undefined) {
			setHovered(false);
		}
	}, [message]);
	const isError = error !== undefined;
	const control = cloneElement(children, {
		"aria-invalid": isError || own["aria-invalid"] === true || undefined,
		"aria-describedby":
			[own["aria-describedby"], message === undefined ? undefined : id]
				.filter(Boolean)
				.join(" ") || undefined,
		className: cn(
			own.className,
			message !== undefined && place === "end" && "pe-9",
			message !== undefined &&
				!isError &&
				"border-warning-accent focus-visible:border-warning-accent focus-visible:ring-warning-accent/30",
		),
	});
	const Icon = isError ? WarningCircleIcon : WarningIcon;
	return (
		<div className="relative" {...keyboard.handlers}>
			{control}
			{message !== undefined && (
				<>
					<span id={id} role={isError ? "alert" : "status"} className="sr-only">
						{message}
					</span>
					<Tooltip
						open={hovered || keyboard.focused}
						triggerId={iconId}
						onOpenChange={(open, details) => {
							setHovered(open);
							if (details.reason === "escape-key") {
								keyboard.setFocused(false);
							}
						}}
					>
						<TooltipTrigger
							id={iconId}
							render={<button type="button" aria-hidden tabIndex={-1} />}
							className={cn(
								"absolute flex",
								PLACE[place],
								isError ? "text-destructive" : "text-warning-accent",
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

export function MessageInput({
	error,
	warning,
	...props
}: ComponentProps<typeof Input> & {
	error?: string;
	warning?: string;
}) {
	return (
		<FieldControl
			error={error}
			warning={warning}
			value={typeof props.value === "string" ? props.value : undefined}
		>
			<Input {...props} />
		</FieldControl>
	);
}
