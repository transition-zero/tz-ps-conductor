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
		succeed(message, end = {}) {
			id = toast.success(message, { id, ...end });
		},
		finish(message, end = {}) {
			id = toast(message, { id, ...end });
		},
		fail(message, end = {}) {
			id = toast.error(message, { id, ...end });
		},
		dismiss() {
			if (id !== undefined) {
				toast.dismiss(id);
				id = undefined;
			}
		},
	};
}
