import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import { WORKFLOW_RENAMES_CHANNEL } from "@/features/workflows/constants";

export type WorkflowRenamed = {
	project: string;
	from: string;
	to: string;
	isDraft: boolean;
};

export type DraftMove = "moved" | "kept" | "none" | "refused";

export type WorkflowRenameAnnounced = WorkflowRenamed & { moved?: DraftMove };

const MOVES: ReadonlySet<unknown> = new Set<DraftMove>([
	"moved",
	"kept",
	"none",
	"refused",
]);

const isRenamed = (data: unknown): data is WorkflowRenameAnnounced => {
	const { project, from, to, isDraft, moved } = (data ??
		{}) as Partial<WorkflowRenameAnnounced>;
	return (
		typeof project === "string" &&
		typeof from === "string" &&
		typeof to === "string" &&
		typeof isDraft === "boolean" &&
		(moved === undefined || MOVES.has(moved))
	);
};

// One channel for the window: a channel never hears its own posts, so this window's
// editor does not follow its own rename twice.
let channel: BroadcastChannel | undefined;

const windowChannel = () => {
	if (typeof BroadcastChannel === "undefined") return undefined;
	channel ??= new BroadcastChannel(WORKFLOW_RENAMES_CHANNEL);
	return channel;
};

/** Tells this profile's other tabs and windows that a workflow was renamed here. */
export function announceWorkflowRenamed(
	renamed: WorkflowRenameAnnounced,
): void {
	windowChannel()?.postMessage(renamed);
}

/** Hears the renames another tab or window announces. */
export function subscribeWorkflowRenamed(
	listener: (renamed: WorkflowRenameAnnounced) => void,
): () => void {
	const held = windowChannel();
	if (held === undefined) return () => {};
	const heard = (event: MessageEvent) => {
		if (isRenamed(event.data)) listener(event.data);
	};
	held.addEventListener("message", heard);
	return () => held.removeEventListener("message", heard);
}

const followed = new Map<string, string>();

const followedKey = (project: string, from: string, isDraft: boolean) =>
	JSON.stringify([project, from, isDraft]);

/** Records a rename this window's editor follows, from before it leaves the old name. */
export function noteFollowedRename({
	project,
	from,
	to,
	isDraft,
}: WorkflowRenamed): void {
	followed.set(followedKey(project, from, isDraft), to);
}

/** Whether the editor moving from `from` to `to` follows a rename of one workflow. */
export const isFollowedRename = ({
	project,
	from,
	to,
	isDraft,
}: WorkflowRenamed): boolean =>
	followed.get(followedKey(project, from, isDraft)) === to;

/** Whether `run` is the stored workflow's, under its name or one the editor follows it to. */
export const isRunOfWorkflow = (
	run: Pick<WorkflowRun, "project" | "name">,
	project: string,
	name: string,
): boolean =>
	run.project === project &&
	(run.name === name ||
		(run.name !== null &&
			isFollowedRename({ project, from: name, to: run.name, isDraft: false })));

/** Forgets a rename the editor did not follow after all. */
export function forgetFollowedRename(renamed: WorkflowRenamed): void {
	if (isFollowedRename(renamed))
		followed.delete(
			followedKey(renamed.project, renamed.from, renamed.isDraft),
		);
}

/** Forgets the rename from `from`, which the editor stayed on. */
export function forgetRenameFollowedFrom(
	project: string,
	from: string,
	isDraft: boolean,
): void {
	followed.delete(followedKey(project, from, isDraft));
}

/** Forgets each rename into `to` once the editor shows it. */
export function forgetRenamesFollowedTo(
	project: string,
	to: string,
	isDraft: boolean,
): void {
	for (const [key, held] of followed) {
		const [heldProject, , heldIsDraft] = JSON.parse(key) as [
			string,
			string,
			boolean,
		];
		if (heldProject === project && heldIsDraft === isDraft && held === to)
			followed.delete(key);
	}
}
