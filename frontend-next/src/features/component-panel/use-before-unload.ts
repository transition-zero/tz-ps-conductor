import { useEffect } from "react";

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
