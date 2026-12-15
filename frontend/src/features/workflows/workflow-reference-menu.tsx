import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import {
	listReferenceOffers,
	type ReferenceOffer,
	type Scope,
	type Wants,
} from "@/features/workflows/scope";
import { useTypeWords } from "@/features/workflows/use-type-words";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { formatReference, type Reference } from "@/features/workflows/values";
import {
	WorkflowPicker,
	type WorkflowPickerItem,
} from "@/features/workflows/workflow-picker";

export function WorkflowReferenceMenu({
	id,
	scope,
	wants,
	label,
	onPick,
	onClear,
	clearLabel,
	finalFocus,
	className,
	invalid,
	describedBy,
	isLoopTest = false,
	children,
}: {
	id?: string;
	scope: Scope;
	wants?: Wants;
	label: string;
	onPick: (reference: Reference) => void;
	onClear?: () => void;
	clearLabel?: string;
	finalFocus?: () => HTMLElement | boolean;
	className?: string;
	invalid?: boolean;
	describedBy?: string;
	isLoopTest?: boolean;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const { form, isReadOnly } = useWorkflowEditing();
	const variables = form?.variables ?? [];
	const [showsAll, setShowsAll] = useState(false);
	const { fitting, other } = listReferenceOffers(scope, variables, wants, {
		isLoopTest,
	});
	const offers = showsAll ? [...fitting, ...other] : fitting;
	const typeWord = useTypeWords();
	const loopWords: Record<string, string> = {
		loop_input: t`The pass's input`,
		loop_item: t`The item of the pass`,
		pass_number: t`The pass number`,
	};
	const itemOf = (offer: ReferenceOffer): WorkflowPickerItem => {
		const written = formatReference(offer.reference);
		const isLoop = offer.group === "loop";
		const label = isLoop
			? (loopWords[offer.reference.kind] ?? written)
			: written;
		const loop = offer.takenBy;
		return {
			key: `${offer.group}:${written}`,
			label,
			keywords: [written, label],
			detail: loop === undefined ? typeWord(offer.type) : t`Taken by ${loop}`,
			isDisabled:
				loop !== undefined ||
				((wants === "operand" ||
					wants === "items" ||
					typeof wants === "function") &&
					other.includes(offer)),
			isCode: !isLoop,
			className: isLoop ? undefined : "text-brand",
			onSelect: () => onPick(offer.reference),
		};
	};
	const group = (name: ReferenceOffer["group"]) =>
		offers.filter((offer) => offer.group === name).map(itemOf);
	const hidden = other.length;
	if (isReadOnly) return <span className={className}>{children}</span>;
	return (
		<WorkflowPicker
			id={id}
			label={label}
			placeholder={t`Find a value`}
			className={className}
			invalid={invalid}
			describedBy={describedBy}
			groups={[
				{ heading: t`Inputs`, items: group("inputs") },
				{ heading: t`Parameters`, items: group("parameters") },
				{ heading: t`Steps above`, items: group("steps") },
				{ heading: t`This loop`, items: group("loop") },
			]}
			finalFocus={finalFocus}
			footer={[
				...(hidden > 0 && !showsAll
					? [
							{
								key: "show-more",
								label: plural(hidden, {
									one: "Show # more that does not fit",
									other: "Show # more that do not fit",
								}),
								className: "text-foreground-faint",
								keepsOpen: true,
								onSelect: () => setShowsAll(true),
							},
						]
					: []),
				...(onClear === undefined
					? []
					: [
							{
								key: "fixed",
								label: clearLabel ?? t`Use a fixed value`,
								onSelect: onClear,
							},
						]),
			]}
		>
			{children}
		</WorkflowPicker>
	);
}
