import { toast } from "sonner";

export interface ToastAction {
	label: string;
	onClick: () => void;
}

export interface ToastEnd {
	description?: string;
	action?: ToastAction;
}

export interface ProgressToast {
	pending(message: string): void;
	succeed(message: string, end?: ToastEnd): void;
	fail(message: string, end?: ToastEnd): void;
}

// One toast, replaced in place at each step. A pending toast stays until it is
// replaced; an action's click closes the toast.
export function progressToast(): ProgressToast {
	let id: string | number | undefined;
	return {
		pending(message) {
			id = toast.loading(message, { id });
		},
		succeed(message, end = {}) {
			id = toast.success(message, { id, ...end });
		},
		fail(message, end = {}) {
			id = toast.error(message, { id, ...end });
		},
	};
}
