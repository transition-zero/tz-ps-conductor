import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { DraftEntry } from "@/features/drafts/draft";
import { discardDraft } from "@/features/drafts/store";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { typeLabel } from "@/features/networks/utils";
import { cn } from "@/lib/utils";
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
import { toast } from "@/ui/toast";

export function DiscardDraftDialog() {
	const network = useDiscardDraft((state) => state.network);
	const close = useDiscardDraft((state) => state.close);
	const [discarding, setDiscarding] = useState(false);
	return (
		<Dialog
			open={network !== null}
			onOpenChange={(next) => {
				if (!next && !discarding) close();
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!discarding}>
				{network && (
					<DiscardDraftDialogBody
						project={network.project}
						name={network.name}
						discarding={discarding}
						onDiscardingChange={setDiscarding}
						onDone={close}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function DiscardDraftDialogBody({
	project,
	name,
	discarding,
	onDiscardingChange,
	onDone,
}: {
	project: string;
	name: string;
	discarding: boolean;
	onDiscardingChange: (discarding: boolean) => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const entries = useDraftRecord(project, name)?.entries ?? [];
	const changes = plural(entries.length, {
		one: "# change",
		other: "# changes",
	});
	const shown = (value: unknown) =>
		value === null || value === undefined || value === ""
			? t`empty`
			: typeof value === "number"
				? i18n.number(value)
				: String(value);
	const detail = (entry: DraftEntry) => {
		if (entry.op === "create") return t`Added`;
		if (entry.op === "delete") return t`Removed`;
		const fields = Object.keys(entry.patch);
		const [only] = fields;
		if (fields.length === 1 && only !== undefined) {
			const before = shown(entry.before[only]);
			const after = shown(entry.patch[only]);
			return t`${only}: ${before} → ${after}`;
		}
		const count = i18n.number(fields.length);
		const listed = fields.slice(0, 3).join(", ");
		return fields.length > 3
			? t`${count} fields: ${listed}…`
			: t`${count} fields: ${listed}`;
	};
	const discard = async () => {
		onDiscardingChange(true);
		const stored = await discardDraft(project, name);
		onDiscardingChange(false);
		onDone();
		if (stored) toast.add({ title: t`Draft discarded`, type: "success" });
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>{t`Discard the draft?`}</DialogTitle>
				<DialogDescription>
					{t`Your ${changes} to ${name} are lost. The saved version stays as it is.`}
				</DialogDescription>
			</DialogHeader>
			<ScrollArea className="max-h-80 min-h-0 rounded-xl border">
				<ul aria-label={t`Changes to discard`} className="divide-y">
					{entries.map((entry) => (
						<li
							key={`${entry.op}/${entry.type}/${entry.name}`}
							className="flex items-center gap-3 px-3 py-2"
						>
							<span className="w-23 shrink-0 truncate text-xs text-muted-foreground">
								{typeLabel(entry.type)}
							</span>
							<span className="min-w-0 flex-1">
								<span
									className={cn(
										"block truncate text-sm text-foreground",
										entry.op === "delete" && "line-through",
									)}
								>
									{entry.name}
								</span>
								<span className="block truncate text-xs text-muted-foreground tabular-nums">
									{detail(entry)}
								</span>
							</span>
						</li>
					))}
				</ul>
			</ScrollArea>
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={discarding}
					onClick={onDone}
				>
					{t`Keep editing`}
				</Button>
				<Button
					type="button"
					variant="destructive"
					size="lg"
					disabled={discarding}
					onClick={() => void discard()}
				>
					{t`Discard changes`}
				</Button>
			</DialogFooter>
		</>
	);
}
