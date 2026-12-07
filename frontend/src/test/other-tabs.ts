import { onTestFinished } from "vitest";
import { holdHandover } from "@/features/drafts/draft-lock";
import { anotherTab } from "@/test/web-locks";

/**
 * Another tab asking this one, the writer, for the network: it waits for the draft's
 * lock and asks for it, as Take over does.
 */
export function askToTakeOver(project: string, network: string): void {
	const key = `${project}/${network}`;
	void anotherTab()
		.locks.request(`conductor.draft/${key}`, () => new Promise<void>(() => {}))
		.catch(() => undefined);
	const channel = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => channel.close());
	channel.postMessage({ kind: "release", key, id: "elsewhere" });
}

/**
 * As `askToTakeOver`, with work held here: the writer hands over only once the returned
 * `finish` lets it settle, so until then it is still the writer, letting go.
 */
export function takeOverElsewhere(project: string, network: string) {
	let finish = () => {};
	void holdHandover(
		project,
		network,
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	onTestFinished(() => finish());
	askToTakeOver(project, network);
	return () => finish();
}

/** What another tab hears on the drafts' channel from now on. */
export function heardElsewhere(): unknown[] {
	const heard: unknown[] = [];
	const channel = new BroadcastChannel("conductor.drafts");
	channel.onmessage = ({ data }) => heard.push(data);
	onTestFinished(() => channel.close());
	return heard;
}
