const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';

export function trapTab(
	root: HTMLElement,
	event: Pick<KeyboardEvent, "shiftKey" | "preventDefault">,
) {
	const all = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
		(element) =>
			element.tabIndex >= 0 &&
			!element.hasAttribute("data-base-ui-focus-guard") &&
			// A control a container or media query hides takes no focus.
			element.checkVisibility?.() !== false,
	);
	const first = all[0];
	const last = all.at(-1);
	const active = document.activeElement;
	if (event.shiftKey && (active === first || active === root)) {
		event.preventDefault();
		last?.focus();
	} else if (!event.shiftKey && active === last) {
		event.preventDefault();
		first?.focus();
	}
}
