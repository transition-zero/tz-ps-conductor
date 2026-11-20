import { QuestionIcon } from "@phosphor-icons/react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "#/ui/components/button";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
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

export function HelpPopover({
	label,
	name,
	description,
}: {
	label: string;
	name?: string;
	description: string | undefined;
}) {
	if (!description) {
		return null;
	}
	return (
		<Popover>
			<PopoverTrigger render={<HelpButton label={label} />} />
			<PopoverContent align="start" className="gap-1.5">
				<div className="flex items-baseline justify-between gap-3">
					<PopoverTitle>{label}</PopoverTitle>
					{name !== undefined && (
						<code className="font-mono text-muted-foreground text-xs">
							{name}
						</code>
					)}
				</div>
				<PopoverDescription className="text-sm wrap-anywhere">
					<DescriptionText text={description} />
				</PopoverDescription>
			</PopoverContent>
		</Popover>
	);
}
