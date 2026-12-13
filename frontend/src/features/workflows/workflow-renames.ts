import { WORKFLOW_RENAMES_CHANNEL } from "@/features/workflows/constants";

export type WorkflowRenamed = {
	project: string;
	from: string;
	to: string;
	isDraft: boolean;
};

const isRenamed = (data: unknown): data is WorkflowRenamed => {
	const { project, from, to, isDraft } = (data ??
		{}) as Partial<WorkflowRenamed>;
	return (
		typeof project === "string" &&
		typeof from === "string" &&
		typeof to === "string" &&
		typeof isDraft === "boolean"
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
export function announceWorkflowRenamed(renamed: WorkflowRenamed): void {
	windowChannel()?.postMessage(renamed);
}

/** Hears the renames another tab or window announces. */
export function subscribeWorkflowRenamed(
	listener: (renamed: WorkflowRenamed) => void,
): () => void {
	const held = windowChannel();
	if (held === undefined) return () => {};
	const heard = (event: MessageEvent) => {
		if (isRenamed(event.data)) listener(event.data);
	};
	held.addEventListener("message", heard);
	return () => held.removeEventListener("message", heard);
}
