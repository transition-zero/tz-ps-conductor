import { useEffect } from "react";

// The browser's own Leave site? prompt while `active`.
export function useBeforeUnload(active: boolean): void {
	useEffect(() => {
		if (!active) return;
		const ask = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = "";
		};
		window.addEventListener("beforeunload", ask);
		return () => window.removeEventListener("beforeunload", ask);
	}, [active]);
}
