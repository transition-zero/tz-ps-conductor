import { useEffect } from "react";

export function SubmitOnModEnter() {
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				event.key !== "Enter" ||
				!(event.metaKey || event.ctrlKey) ||
				event.defaultPrevented ||
				event.isComposing ||
				!(event.target instanceof Element)
			) {
				return;
			}
			const form = event.target.closest("form");
			if (form === null) {
				return;
			}
			event.preventDefault();
			form.requestSubmit();
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, []);
	return null;
}
