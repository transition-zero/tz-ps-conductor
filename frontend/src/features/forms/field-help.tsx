import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useContext } from "react";
import { PopupContainer } from "@/components/popup-container";
import { hasFieldHelp } from "@/features/forms/utils";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/ui/button";
import { ExternalLinkIcon, InfoIcon } from "@/ui/icons";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverTitle,
	PopoverTrigger,
} from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

// The framework marks an attribute name with backticks and a subscript with tildes:
// "Ignored if `p_nom_extendable=True`", "MWh~elec~".
const MARKS = /`([^`]+)`|~([^~]+)~/g;

function DescriptionText({ text }: { text: string }) {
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
					className="rounded-sm bg-muted px-1 font-mono text-foreground text-xs"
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

/**
 * The ⓘ that opens a field's help on click: its name, attribute, unit and description,
 * or `children` in the description's place, shown as given, then `link`.
 * Renders nothing when there is none of them to show.
 */
export function FieldHelp({
	label,
	attribute,
	unit,
	description,
	children,
	link,
}: {
	label: string;
	attribute?: string;
	unit?: string | null;
	description?: string | null;
	children?: ReactNode;
	link?: { href: string; text: string };
}) {
	const { t } = useLingui();
	const container = useContext(PopupContainer);
	const linkText = link?.text;
	if (
		children == null &&
		link === undefined &&
		!hasFieldHelp({ description, unit })
	)
		return null;
	return (
		<Popover>
			<PopoverTrigger
				render={
					<button
						type="button"
						aria-label={t`About ${label}`}
						// The 24px target overhangs the line it sits on rather than heighten it.
						className="-my-1.5 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
						// A grid header sorts on a click that reaches it.
						onClick={(event) => event.stopPropagation()}
					/>
				}
			>
				<InfoIcon className="size-3.5" />
			</PopoverTrigger>
			<PopoverContent container={container} align="end" className="gap-0 p-0">
				<ScrollArea className="flex max-h-80 min-h-0 flex-col">
					<div className="flex flex-col gap-1.5 p-3">
						<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
							<PopoverTitle className="wrap-anywhere">{label}</PopoverTitle>
							{attribute !== undefined && (
								<code className="font-mono text-muted-foreground text-xs wrap-anywhere">
									{attribute}
								</code>
							)}
						</div>
						{unit && (
							<p className="flex gap-1.5 text-xs">
								<span className="text-muted-foreground">{t`Unit`}</span>
								<span className="wrap-anywhere">{unit}</span>
							</p>
						)}
						{children != null ? (
							<PopoverDescription className="text-sm wrap-anywhere">
								{children}
							</PopoverDescription>
						) : (
							description && (
								<PopoverDescription className="text-sm wrap-anywhere">
									<DescriptionText text={description} />
								</PopoverDescription>
							)
						)}
						{link !== undefined && (
							<a
								href={link.href}
								target="_blank"
								rel="noopener noreferrer"
								aria-label={t`${linkText} (opens in a new tab)`}
								className={cn(
									buttonVariants({
										variant: "link",
										size: "xs",
										className: "h-auto self-start p-0",
									}),
								)}
							>
								{link.text}
								<ExternalLinkIcon aria-hidden />
							</a>
						)}
					</div>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}
