import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useId, useState } from "react";
import { GROUPS } from "@/features/component-panel/constants";
import type { PanelField } from "@/features/component-panel/panel-fields";
import { useGroupNames } from "@/features/component-panel/use-group-names";
import { Button } from "@/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/collapsible";
import { ChevronUpIcon } from "@/ui/icons";

// The fields a failed submit found invalid; each round opens the sections holding them.
export interface Reveal {
	round: number;
	fields: ReadonlySet<string>;
	lead: boolean;
}

// Required first, then each group's usual fields, then Show all for the rest.
export function GroupedFields({
	listed,
	renderField,
	lead,
	reveal,
	all,
	onShowAll,
}: {
	listed: readonly PanelField[];
	renderField: (each: PanelField) => ReactNode;
	// Rows at the head of Required, ahead of the required fields.
	lead?: ReactNode;
	reveal?: Reveal;
	all: boolean;
	onShowAll: () => void;
}) {
	const { t } = useLingui();
	const groupName = useGroupNames();
	const required = listed.filter((each) => each.required);
	const holdsInvalid = (fields: readonly PanelField[]) =>
		reveal !== undefined &&
		fields.some((each) => reveal.fields.has(each.field.name));
	return (
		<>
			{(lead !== undefined || required.length > 0) && (
				<PanelSection
					title={t`Required`}
					round={reveal?.round ?? 0}
					opens={
						(reveal?.lead === true && lead !== undefined) ||
						holdsInvalid(required)
					}
				>
					{lead}
					{required.map(renderField)}
				</PanelSection>
			)}
			{GROUPS.map((group) => {
				const shownHere = listed.filter(
					(each) =>
						each.group === group && !each.required && (all || each.usual),
				);
				if (shownHere.length === 0) return null;
				return (
					<PanelSection
						key={group ?? ""}
						title={group === null ? t`Other` : groupName[group]}
						round={reveal?.round ?? 0}
						opens={holdsInvalid(shownHere)}
					>
						{shownHere.map(renderField)}
					</PanelSection>
				);
			})}
			{!all && listed.some((each) => !each.required && !each.usual) && (
				<Button
					type="button"
					variant="link"
					size="xs"
					className="ms-2 mt-2"
					onClick={onShowAll}
				>
					{t`${plural(listed.length, {
						one: "Show all # field",
						other: "Show all # fields",
					})}`}
				</Button>
			)}
		</>
	);
}

function PanelSection({
	title,
	round = 0,
	opens = false,
	children,
}: {
	title: string;
	round?: number;
	opens?: boolean;
	children: ReactNode;
}) {
	const trigger = useId();
	const [open, setOpen] = useState(true);
	const [seen, setSeen] = useState(round);
	if (round !== seen) {
		setSeen(round);
		if (opens) setOpen(true);
	}
	return (
		<Collapsible
			open={open}
			onOpenChange={setOpen}
			render={<section aria-labelledby={trigger} className="border-b px-4" />}
		>
			<CollapsibleTrigger
				id={trigger}
				className="group/fold flex h-11 w-full items-center text-start text-sm font-medium"
			>
				<span className="flex-1">{title}</span>
				<ChevronUpIcon className="size-3.5 rotate-180 text-muted-foreground transition-transform group-data-panel-open/fold:rotate-0" />
			</CollapsibleTrigger>
			{/* Kept mounted, so a folded field in a form keeps its input and its check. */}
			<CollapsibleContent keepMounted className="flex flex-col gap-3 pb-3">
				{children}
			</CollapsibleContent>
		</Collapsible>
	);
}
