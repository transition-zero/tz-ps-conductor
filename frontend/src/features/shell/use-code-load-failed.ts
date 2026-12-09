import { useEffect, useState } from "react";

/** Whether a code file has failed to load since the page opened, as Vite reports it. */
export function useCodeLoadFailed() {
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		const fail = () => setFailed(true);
		window.addEventListener("vite:preloadError", fail);
		return () => window.removeEventListener("vite:preloadError", fail);
	}, []);
	return failed;
}
