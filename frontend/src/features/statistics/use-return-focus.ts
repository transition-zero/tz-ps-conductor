import { create } from "zustand";

type Place = { project: string; network: string };

export type Request =
	| ({ kind: "add" } & Place)
	| ({ kind: "actions"; statistic: string } & Place);

// A key or click after a focus request means the person has gone elsewhere. Returns a
// function that stops watching.
function watchForLeaving(onLeave: () => void) {
	const stop = () => {
		clearTimeout(timer);
		document.removeEventListener("pointerdown", leave, true);
		document.removeEventListener("keydown", leave, true);
	};
	const leave = () => {
		stop();
		onLeave();
	};
	const timer = setTimeout(leave, 10_000);
	document.addEventListener("pointerdown", leave, true);
	document.addEventListener("keydown", leave, true);
	return stop;
}

export const useReturnFocus = create<{
	request: Request | null;
	ask: (request: Request) => void;
}>((set, get) => ({
	request: null,
	// A request outlives the overlay so a button the page re-mounts afterwards can take
	// it; leaving drops it rather than stealing focus.
	ask: (request) => {
		set({ request });
		watchForLeaving(() => {
			if (get().request === request) set({ request: null });
		});
	},
}));

/**
 * Asks once `pending`, a reload the overlay closed over, has settled and `decide` can see
 * its outcome. The person leaving meanwhile cancels it.
 */
export function askWhenSettled(
	pending: Promise<unknown> | undefined,
	decide: () => Request,
) {
	const { ask } = useReturnFocus.getState();
	if (pending === undefined) {
		ask(decide());
		return;
	}
	let left = false;
	const stop = watchForLeaving(() => {
		left = true;
	});
	void pending.then(() => {
		stop();
		if (!left) ask(decide());
	});
}

// The closing overlay can still hold the page inert on the first try, so focus is
// retried for a few frames. The request stays after it lands, so a button the page
// replaces afterwards takes focus too, until the person does something else.
export function takeReturnFocus(element: HTMLElement | null, request: Request) {
	let tries = 0;
	const attempt = () => {
		// A key or click since has cancelled the request, so a queued attempt does nothing.
		if (useReturnFocus.getState().request !== request) return;
		element?.focus();
		if (
			document.activeElement !== element &&
			element?.isConnected &&
			tries++ < 20
		)
			requestAnimationFrame(attempt);
	};
	attempt();
}
