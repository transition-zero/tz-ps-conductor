import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type RefObject, useRef } from "react";
import type { DeletePlan } from "@/features/components/delete-plan";
import type { TypeNoun } from "@/features/components/use-range-writes";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel, typeSingularLabel } from "@/features/networks/utils";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { ScrollArea } from "@/ui/scroll-area";

const typeWord = (type: string) => typeSingularLabel(type) ?? typeLabel(type);

export interface DeleteDialogProps {
	plan: DeletePlan | undefined;
	noun: TypeNoun;
	// url token -> the type's glyph
	glyphOf: (type: string) => string;
	onConfirm: () => void;
	onCancel: () => void;
	// Where focus goes once the dialog closes; the dialog's own default is the button
	// that opened it, which a confirm can take away.
	finalFocus: () => boolean;
}

export function DeleteDialog({
	plan,
	noun,
	glyphOf,
	onConfirm,
	onCancel,
	finalFocus,
}: DeleteDialogProps) {
	const cancel = useRef<HTMLButtonElement>(null);
	return (
		<Dialog
			open={plan !== undefined}
			onOpenChange={(open) => {
				if (!open) onCancel();
			}}
		>
			<DialogContent
				className="sm:max-w-140"
				initialFocus={cancel}
				finalFocus={finalFocus}
			>
				{plan && (
					<DeleteDialogBody
						plan={plan}
						noun={noun}
						glyphOf={glyphOf}
						onConfirm={onConfirm}
						onCancel={onCancel}
						cancel={cancel}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function DeleteDialogBody({
	plan,
	noun,
	glyphOf,
	onConfirm,
	onCancel,
	cancel,
}: Omit<DeleteDialogProps, "finalFocus"> & {
	plan: DeletePlan;
	cancel: RefObject<HTMLButtonElement | null>;
}) {
	const { t } = useLingui();
	const targets = plan.rows.filter((row) => row.target);
	const referrers = plan.rows.filter((row) => !row.target);
	const [only] = targets.length === 1 ? targets : [];
	const one = noun.one;
	const many = noun.other;
	const component = only?.shown ?? "";
	const title =
		only === undefined
			? plural(targets.length, {
					one: `Delete # ${one}?`,
					other: `Delete # ${many}?`,
				})
			: t`Delete ${one} ${component}?`;
	// Only a row whose fields name a target refers to it; one taken through another
	// row, or by a held delete, is only deleted with it.
	const indirect = referrers.some(
		(row) => row.attributes.length === 0 || row.refersTo !== undefined,
	);
	const refer = indirect
		? only === undefined
			? plural(referrers.length, {
					one: "# more component is deleted with them.",
					other: "# more components are deleted with them.",
				})
			: plural(referrers.length, {
					one: "# more component is deleted with it.",
					other: "# more components are deleted with it.",
				})
		: only === undefined
			? plural(referrers.length, {
					one: "# component refers to them. It is deleted with them.",
					other: "# components refer to them. They are deleted with them.",
				})
			: plural(referrers.length, {
					one: `# component refers to ${component}. It is deleted with it.`,
					other: `# components refer to ${component}. They are deleted with it.`,
				});
	const refersToText = (name: string) => t`refers to ${name}`;
	// Discard brings back only what was saved: a row the draft adds leaves with it.
	const discardable = plan.rows.every((row) => !row.unsaved);
	const draftNote =
		plan.rows.length === 1
			? discardable
				? t`The delete goes to your draft. Undo or Discard brings it back.`
				: t`The delete goes to your draft. Undo brings it back.`
			: discardable
				? t`The deletes go to your draft. Undo or Discard brings them back.`
				: t`The deletes go to your draft. Undo brings them back.`;
	return (
		<>
			<DialogHeader>
				<DialogTitle>{title}</DialogTitle>
				<DialogDescription>
					{referrers.length === 0 ? draftNote : refer}
				</DialogDescription>
			</DialogHeader>
			{referrers.length > 0 && (
				<ScrollArea className="max-h-72 min-h-0 rounded-lg bg-muted">
					<ul
						aria-label={
							only === undefined ? t`Deleted with them` : t`Deleted with it`
						}
						className="py-1.5"
					>
						{referrers.map((row) => (
							<li
								key={JSON.stringify([row.type, row.name])}
								className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1"
							>
								<ComponentGlyph
									glyph={glyphOf(row.type)}
									className="shrink-0"
								/>
								<span className="min-w-24 flex-1 truncate text-sm text-foreground">
									{row.shown}
								</span>
								<span className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
									{[
										typeWord(row.type),
										...row.attributes,
										...(row.refersTo ?? []).flatMap(({ name, attributes }) => [
											...attributes,
											refersToText(name),
										]),
										...(row.unsaved ? [t`Added in your draft`] : []),
									].join(" · ")}
								</span>
							</li>
						))}
					</ul>
				</ScrollArea>
			)}
			{plan.advisory.length > 0 && (
				<ScrollArea className="max-h-32 min-h-0 shrink-0 rounded-md border border-warning/30 bg-warning/10">
					<div className="flex flex-col gap-1 px-3 py-2 text-sm text-warning-text">
						{plan.advisory.map((referrer) => {
							const kind = typeWord(referrer.type);
							const { name, attribute } = referrer;
							return (
								<p key={JSON.stringify([referrer.type, name, attribute])}>
									{t`${kind} ${name}'s ${attribute} will name nothing.`}
								</p>
							);
						})}
					</div>
				</ScrollArea>
			)}
			{referrers.length > 0 && (
				<p className="text-sm text-muted-foreground">{draftNote}</p>
			)}
			<DialogFooter>
				<Button
					ref={cancel}
					type="button"
					variant="outline"
					size="lg"
					onClick={onCancel}
				>
					{t`Cancel`}
				</Button>
				<Button
					type="button"
					variant="destructive"
					size="lg"
					onClick={onConfirm}
				>
					{plural(plan.rows.length, {
						one: "Delete # component",
						other: "Delete # components",
					})}
				</Button>
			</DialogFooter>
		</>
	);
}
