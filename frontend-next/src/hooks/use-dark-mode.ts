import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
	const observer = new MutationObserver(onChange);
	observer.observe(document.documentElement, { attributeFilter: ["class"] });
	return () => observer.disconnect();
}

export function useDarkMode() {
	return useSyncExternalStore(subscribe, () =>
		document.documentElement.classList.contains("dark"),
	);
}
