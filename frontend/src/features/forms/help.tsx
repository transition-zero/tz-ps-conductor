import { QuestionIcon } from "@phosphor-icons/react";
import { type ComponentProps, type ReactNode, useId, useState } from "react";
import { Button } from "#/ui/components/button";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "#/ui/components/popover";

// PyPSA marks an attribute name with backticks and a subscript with tildes:
// "Ignored if `p_nom_extendable=True`", "MWh~elec~".
const MARKS = /`([^`]+)`|~([^~]+)~/g;

export function DescriptionText({ text }: { text: string }) {
	const parts: ReactNode[] = [];
	let at = 0;
	for (const match of text.matchAll(MARKS)) {
		parts.push(text.slice(at, match.index));
		const [, code, sub] = match;
		parts.push(
			code === undefined ? (
				<sub key={match.index}>{sub}</sub>
			) : (
				<code
					key={match.index}
					className="rounded-sm bg-muted px-1 font-mono text-[0.9em] text-foreground"
				>
					{code}
				</code>
			),
		);
		at = match.index + match[0].length;
	}
	parts.push(text.slice(at));
	return <>{parts}</>;
}

function HelpButton({
	label,
	...props
}: ComponentProps<typeof Button> & { label: string }) {
	return (
		<Button
			type="button"
			variant="ghost"
			size="icon-xs"
			aria-label={`About ${label}`}
			{...props}
		>
			<QuestionIcon />
		</Button>
	);
}

/** A field's description behind a button beside its label, rather than a line under it. */
export function useHelp(label: string, description: string | undefined) {
	const id = useId();
	const [open, setOpen] = useState(false);
	if (!description) {
		return { button: null, note: null };
	}
	return {
		button: (
			<HelpButton
				label={label}
				aria-expanded={open}
				aria-controls={id}
				onClick={() => setOpen(!open)}
			/>
		),
		note: open ? (
			<div
				id={id}
				role="note"
				className="rounded-md border bg-muted/50 px-2.5 py-2 text-muted-foreground text-sm"
			>
				<DescriptionText text={description} />
			</div>
		) : null,
	};
}

// Where a note under the field has no room, as in a grid's column header.
export function HelpPopover({
	label,
	name,
	description,
}: {
	label: string;
	name: string;
	description: string;
}) {
	return (
		<Popover>
			<PopoverTrigger render={<HelpButton label={label} />} />
			<PopoverContent align="start" className="w-72 gap-1.5">
				<div className="flex items-baseline justify-between gap-3">
					<PopoverTitle>{label}</PopoverTitle>
					<code className="font-mono text-muted-foreground text-xs">
						{name}
					</code>
				</div>
				<p className="text-muted-foreground text-sm">
					<DescriptionText text={description} />
				</p>
			</PopoverContent>
		</Popover>
	);
}
