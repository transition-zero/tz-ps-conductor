import { t } from "@lingui/core/macro";
import {
	announceRenamed,
	type Reservation,
	reserveDraft,
} from "@/features/drafts/draft-lock";
import {
	holdUnload,
	moveDraft,
	moveProjectDrafts,
} from "@/features/drafts/store";
import {
	moveChartList,
	moveProjectChartLists,
} from "@/features/visualisation/use-chart-lists";
import { toast } from "@/ui/toast";

// After a rename the server accepted: a draft that cannot move stays under the old
// name, and the person is told where it is. `reservation` is the new name's lock, taken
// before the rename was sent.
export async function moveDraftOnRename(
	project: string,
	from: string,
	to: string,
	reservation?: Reservation,
): Promise<void> {
	moveChartList(project, from, to);
	// The new name's lock is another tab's: the draft stays under the old name.
	const moved = await holdUnload(
		(reservation === undefined
			? reserveDraft(project, from, to)
			: Promise.resolve(reservation)
		).then((held) =>
			held === "taken" ? "refused" : moveDraft(project, from, to, held.token),
		),
	);
	announceRenamed(project, from, to);
	if (moved === "kept") {
		toast.add({
			title: t`${to} already had a draft in this browser, so the draft made on ${from} was not moved.`,
			type: "warning",
		});
	}
	if (moved === "refused") {
		toast.add({
			title: t`This browser would not move your draft to ${to}.`,
			description: t`It stays in this browser under the old name, ${from}.`,
			type: "warning",
		});
	}
}

export async function moveProjectDraftsOnRename(
	from: string,
	to: string,
): Promise<void> {
	moveProjectChartLists(from, to);
	for (const { network, moved } of await moveProjectDrafts(from, to)) {
		if (moved === "kept") {
			toast.add({
				title: t`${network} in ${to} already had a draft in this browser, so the draft made in ${from} was not moved.`,
				type: "warning",
			});
		}
		if (moved === "refused") {
			toast.add({
				title: t`This browser would not move your draft of ${network} to ${to}.`,
				description: t`It stays in this browser under the old name, ${from}.`,
				type: "warning",
			});
		}
	}
}
