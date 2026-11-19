import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
	const observer = new MutationObserver(onChange);
	observer.observe(document.documentElement, { attributeFilter: ["class"] });
	return () => observer.disconnect();
}

// The theme provider sets the root's class after it renders, so a reader of the
// resolved theme's colours waits for the class rather than for the provider.
export function useDarkMode() {
	return useSyncExternalStore(subscribe, () =>
		document.documentElement.classList.contains("dark"),
	);
}
