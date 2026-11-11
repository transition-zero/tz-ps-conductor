import { cn } from "cn";
import type { ReactNode } from "react";
import { plural } from "#/lib/format-number";
import type { DraftEntry } from "./draft/draft";
import { type TypeNames, typeNameOf } from "./type-label";

const OP_BADGE = {
	create: "bg-success/15 text-success",
	update: "bg-warning-accent/20 text-warning",
	delete: "bg-destructive/15 text-destructive",
} as const;

export function changesLabel(count: number): string {
	return plural(count, "unsaved change");
}

export function draftLabel(changes: number, series: number): string {
	return [
		changes > 0 ? changesLabel(changes) : undefined,
		series > 0 ? `${plural(series, "series", "series")} changed` : undefined,
	]
		.filter((part) => part !== undefined)
		.join(" · ");
}

export function referrersLabel(count: number): string {
	return `and ${plural(count, "referrer")}`;
}

export function OpBadge({
	op,
	className,
}: {
	op: DraftEntry["op"];
	className?: string;
}) {
	return (
		<span
			className={cn(
				"rounded px-1.5 py-0.5 font-medium text-xs",
				OP_BADGE[op],
				className,
			)}
		>
			{op}
		</span>
	);
}

export function ChangeList({
	className,
	children,
	...props
}: {
	"aria-label"?: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<ul
			className={cn(
				"max-h-64 divide-y overflow-auto rounded-md border",
				className,
			)}
			{...props}
		>
			{children}
		</ul>
	);
}

export function ChangeRow({
	entry,
	typeNames,
	details,
	className,
	badgeClassName,
	children,
	...props
}: {
	entry: DraftEntry;
	typeNames: TypeNames;
	details: ReactNode;
	"aria-label"?: string;
	className?: string;
	badgeClassName?: string;
	children?: ReactNode;
}) {
	return (
		<li
			className={cn(
				"flex flex-wrap items-center gap-2 px-3 py-2 text-sm",
				className,
			)}
			{...props}
		>
			<OpBadge op={entry.op} className={badgeClassName} />
			<span className="shrink-0 font-mono">
				{typeNameOf(typeNames, entry.type)} {entry.name}
			</span>
			<span className="min-w-0 flex-1 break-words text-muted-foreground">
				{details}
			</span>
			{children}
		</li>
	);
}

interface SeriesKey {
	type: string;
	attribute: string;
	component: string;
}

// The series of a draft, each with the messages a refusal left on it.
export function SeriesChangeList({
	series,
	typeNames,
	messagesOf = () => [],
	...props
}: {
	"aria-label": string;
	series: readonly SeriesKey[];
	typeNames: TypeNames;
	messagesOf?: (series: SeriesKey) => readonly string[];
}) {
	return (
		<ChangeList {...props}>
			{series.map((each) => {
				const label = `${typeNameOf(typeNames, each.type)} ${each.component} ${each.attribute}`;
				const messages = messagesOf(each);
				return (
					<li
						key={`${each.type}\u0000${each.attribute}\u0000${each.component}`}
						aria-label={label}
						className={cn(
							"px-3 py-1.5 text-sm",
							messages.length > 0 && "bg-destructive/10",
						)}
					>
						<span className="font-medium">
							{typeNameOf(typeNames, each.type)} {each.component}
						</span>{" "}
						<span className="font-mono text-muted-foreground text-xs">
							{each.attribute}
						</span>
						{messages.map((message) => (
							<p key={message} className="font-mono text-destructive text-xs">
								{message}
							</p>
						))}
					</li>
				);
			})}
		</ChangeList>
	);
}
