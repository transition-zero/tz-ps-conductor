import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useId } from "react";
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

// Required first, then each group's usual fields, then Show all for the rest.
export function GroupedFields({
	listed,
	renderField,
	lead,
	all,
	onShowAll,
}: {
	listed: readonly PanelField[];
	renderField: (each: PanelField) => ReactNode;
	// Rows at the head of Required, ahead of the required fields.
	lead?: ReactNode;
	all: boolean;
	onShowAll: () => void;
}) {
	const { t } = useLingui();
	const groupName = useGroupNames();
	const required = listed.filter((each) => each.required);
	return (
		<>
			{(lead !== undefined || required.length > 0) && (
				<PanelSection title={t`Required`}>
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
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	const trigger = useId();
	return (
		<Collapsible
			defaultOpen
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
