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

// `through` holds the names a chain of renames passed through, which a run read during
// the chain can still carry, until the editor reaches `to` or stays.
const followed = new Map<
	string,
	{ to: string; through: ReadonlySet<string> }
>();

const followedKey = (project: string, from: string, isDraft: boolean) =>
	JSON.stringify([project, from, isDraft]);

/** Records a rename this window's editor follows, from before it leaves the old name. */
export function noteFollowedRename({
	project,
	from,
	to,
	isDraft,
}: WorkflowRenamed): void {
	const key = followedKey(project, from, isDraft);
	const held = followed.get(key);
	const through = new Set(held && [...held.through, held.to]);
	through.delete(to);
	followed.set(key, { to, through });
}

/** Whether the editor moving from `from` to `to` follows a rename of one workflow. */
export const isFollowedRename = ({
	project,
	from,
	to,
	isDraft,
}: WorkflowRenamed): boolean =>
	followed.get(followedKey(project, from, isDraft))?.to === to;

/**
 * Whether `run` is the stored workflow's, under its name or one the editor follows it to
 * or through.
 */
export const isRunOfWorkflow = (
	run: Pick<WorkflowRun, "project" | "name">,
	project: string,
	name: string,
): boolean => {
	if (run.project !== project) return false;
	if (run.name === name) return true;
	const held = followed.get(followedKey(project, name, false));
	return (
		run.name !== null &&
		held !== undefined &&
		(held.to === run.name || held.through.has(run.name))
	);
};

/** The names whose editor follows a chain of renames that has reached `name` and not ended. */
export const namesFollowingInto = (
	project: string,
	name: string,
	isDraft: boolean,
): string[] =>
	[...followed].flatMap(([key, held]) => {
		const [heldProject, from, heldIsDraft] = JSON.parse(key) as [
			string,
			string,
			boolean,
		];
		return heldProject === project &&
			heldIsDraft === isDraft &&
			(held.to === name || held.through.has(name))
			? [from]
			: [];
	});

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
		if (heldProject === project && heldIsDraft === isDraft && held.to === to)
			followed.delete(key);
	}
}

export function forgetFollowedRenames(): void {
	followed.clear();
}
