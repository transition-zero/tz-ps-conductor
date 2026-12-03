import { t } from "@lingui/core/macro";
import { getNetworkVersion } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { announceRenamed, type Reserving } from "@/features/drafts/draft-lock";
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

// The rename's version as a move onto it from its parent, which differs from it only in
// the name. A version the rename's answer reports may be a later save, whose parent is
// then the rename's version, which no draft rests on yet.
async function renamedOnto(project: string, name: string, version?: string) {
	if (version === undefined) return undefined;
	try {
		const parent = (await getNetworkVersion(project, name, version))
			.parent_version_id;
		return parent == null ? undefined : { from: parent, to: version };
	} catch {
		return undefined;
	}
}

/**
 * After a rename the server accepted: a draft that cannot move stays under the old
 * name, and the person is told where it is. `reservation` is the new name's lock, taken
 * before the rename was sent. `version` is the one the rename's answer reports: a draft
 * made on the version the rename was made on moves onto it, so it is not stale.
 */
export async function moveDraftOnRename(
	project: string,
	from: string,
	to: string,
	reservation: Reserving,
	version?: string,
): Promise<void> {
	moveChartList(project, from, to);
	const moved = await holdUnload(
		renamedOnto(project, to, version).then((onto) =>
			moveDraft(project, from, to, reservation.token, onto),
		),
	);
	announceRenamed(project, from, to);
	reservation.handOff();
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
	held?: ReadonlySet<string>,
): Promise<void> {
	moveProjectChartLists(from, to);
	for (const { network, moved } of await moveProjectDrafts(from, to, held)) {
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
