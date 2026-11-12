import { cn } from "cn";
import { plural } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { entryId } from "../draft/draft";
import { singular, type TypeNames, typeLabel, typeNameOf } from "../type-label";
import { type DeletePlan, isCascade } from "./plan";

function title(plan: DeletePlan, componentType: string, type: string): string {
	const targets = plan.rows.filter((row) => row.target);
	const [only] = targets;
	return targets.length === 1 && only !== undefined
		? `Delete ${singular(componentType)} ${only.name}?`
		: `Delete ${targets.length} ${typeLabel(type)}?`;
}

const NOTE =
	"rounded-md border border-warning-accent/40 bg-warning-accent/10 px-3 py-2 text-sm";

export function DeleteComponentsDialog({
	plan,
	type,
	componentType,
	typeNames,
	onConfirm,
	onCancel,
}: {
	plan: DeletePlan | undefined;
	type: string;
	componentType: string;
	typeNames: TypeNames;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	if (plan === undefined) {
		return null;
	}
	const targets = plan.rows.filter((row) => row.target);
	const [only] = targets;
	const them = targets.length === 1 && only !== undefined ? only.name : "them";
	const cascade = isCascade(plan);
	const count = plan.rows.length;

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) {
					onCancel();
				}
			}}
		>
			<DialogContent className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{title(plan, componentType, type)}</DialogTitle>
					<DialogDescription>
						{cascade
							? `Other components require ${them}. Deleting ${targets.length === 1 ? "it" : "them"} deletes those too, in the same draft.`
							: "The delete joins your draft. Nothing is deleted until you save."}
					</DialogDescription>
				</DialogHeader>
				<ul className="max-h-72 divide-y overflow-auto rounded-md border">
					{plan.rows.map((row) => (
						<li
							key={entryId(row)}
							className="flex items-baseline gap-2 px-3 py-2 text-sm"
						>
							<span className="rounded bg-destructive/15 px-1.5 py-0.5 font-medium text-destructive text-xs">
								delete
							</span>
							<span className="font-mono">
								{typeNameOf(typeNames, row.type)} {row.name}
							</span>
							{row.attributes.length > 0 && (
								<span className="text-muted-foreground">
									{row.attributes.join(", ")}
								</span>
							)}
							{row.unsaved && (
								<span className="rounded border border-dashed px-1.5 py-0.5 text-muted-foreground text-xs">
									unsaved
								</span>
							)}
							{row.edited && (
								<span className="text-muted-foreground text-xs italic">
									· its draft edits are dropped
								</span>
							)}
						</li>
					))}
				</ul>
				{cascade && (
					<p className={NOTE}>
						Read from the saved version and your draft's new components, less
						any your draft already moved off {them}. Or keep them: point them at
						another {singular(componentType)} first.
					</p>
				)}
				{plan.advisory.length > 0 && (
					<div className={cn(NOTE, "flex flex-col gap-1")}>
						{plan.advisory.map((referrer) => (
							<p key={`${entryId(referrer)}/${referrer.attribute}`}>
								{typeNameOf(typeNames, referrer.type)} {referrer.name}'s{" "}
								{referrer.attribute} will name nothing.
							</p>
						))}
					</div>
				)}
				<DialogFooter>
					<Button variant="outline" onClick={onCancel}>
						Cancel
					</Button>
					<Button variant="destructive" onClick={onConfirm}>
						Delete {plural(count, "component")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
