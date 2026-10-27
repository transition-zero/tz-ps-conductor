import { type FocusEvent, useState } from "react";

// Not `:focus-visible`: a text input matches it on a click too.
let lastByPointer = false;
document.addEventListener(
	"pointerdown",
	() => {
		lastByPointer = true;
	},
	true,
);
document.addEventListener(
	"keydown",
	() => {
		lastByPointer = false;
	},
	true,
);

/** Whether focus inside an element came from the keyboard rather than a pointer, so a
 * click into a control does not count. Spread `handlers` on the element. */
export function useKeyboardFocusWithin() {
	const [focused, setFocused] = useState(false);
	const handlers = {
		onFocus: (event: FocusEvent<HTMLElement>) => {
			// React bubbles focus out of portals; a popup's focus is not the element's.
			if (event.currentTarget.contains(event.target)) {
				setFocused(!lastByPointer);
			}
		},
		onBlur: (event: FocusEvent<HTMLElement>) => {
			if (!event.currentTarget.contains(event.relatedTarget)) {
				setFocused(false);
			}
		},
	};
	return { focused, setFocused, handlers };
}
