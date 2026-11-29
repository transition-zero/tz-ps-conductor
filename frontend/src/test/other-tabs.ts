import { onTestFinished } from "vitest";
import { holdHandover } from "@/features/drafts/draft-lock";
import { anotherTab } from "@/test/web-locks";

/**
 * Another tab taking the network over from this one, the writer: it waits for the
 * draft's lock and asks for it. The writer hands over only once the returned `finish`
 * lets the work it holds settle, so until then it is still the writer, letting go.
 */
export function takeOverElsewhere(project: string, network: string) {
	const key = `${project}/${network}`;
	let finish = () => {};
	void holdHandover(
		project,
		network,
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	void anotherTab()
		.locks.request(`conductor.draft/${key}`, () => new Promise<void>(() => {}))
		.catch(() => undefined);
	const channel = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => {
		finish();
		channel.close();
	});
	channel.postMessage({ kind: "release", key, id: "elsewhere" });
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
