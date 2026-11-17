import { toast } from "sonner";

export interface ToastAction {
	label: string;
	onClick: () => void;
}

export interface ToastEnd {
	description?: string;
	action?: ToastAction;
	duration?: number;
	// Sonner lets a swipe close any toast unless this is false.
	dismissible?: boolean;
}

export interface ProgressToast {
	pending(message: string, step?: ToastEnd): void;
	succeed(message: string, end?: ToastEnd): void;
	// An end that is neither, such as work the user stopped.
	finish(message: string, end?: ToastEnd): void;
	fail(message: string, end?: ToastEnd): void;
	dismiss(): void;
}

// One toast, replaced in place at each step. A pending toast stays until it is
// replaced; an action's click closes the toast.
export function progressToast(): ProgressToast {
	let id: string | number | undefined;
	return {
		pending(message, step = {}) {
			id = toast.loading(message, { id, ...step });
		},
		// Sonner merges an update into the toast this id holds, so each end clears the
		// action of the step before it; an end that passes its own action still wins.
		succeed(message, end = {}) {
			id = toast.success(message, { id, action: undefined, ...end });
		},
		finish(message, end = {}) {
			id = toast(message, { id, action: undefined, ...end });
		},
		fail(message, end = {}) {
			id = toast.error(message, { id, action: undefined, ...end });
		},
		dismiss() {
			if (id !== undefined) {
				toast.dismiss(id);
				id = undefined;
			}
		},
	};
}
