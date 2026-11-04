import { useMatches } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { loadUserpilot, type Userpilot } from "./userpilot";

/** Userpilot is told the route's pattern, `/projects/$project`, never its path: a path
 * holds project and network names. It starts only on a route with no parameters,
 * because the SDK records the address it starts on. */
export function ProductTips() {
	const bridge = window.desktop?.productTips;
	const [token, setToken] = useState<string>();
	const userpilot = useRef<Promise<Userpilot>>(undefined);
	const page = useMatches({
		select: (matches) => matches.at(-1)?.fullPath.replace(/(.)\/$/, "$1"),
	});
	const named = useMatches({
		select: (matches) => Object.keys(matches.at(-1)?.params ?? {}).length > 0,
	});

	useEffect(() => {
		if (bridge === undefined) {
			return;
		}
		let live = true;
		void bridge.token().then((current) => {
			if (live) {
				setToken(current);
			}
		});
		const stop = bridge.onTokenChange(setToken);
		return () => {
			live = false;
			stop();
		};
	}, [bridge]);

	useEffect(() => {
		if (token === undefined || page === undefined) {
			return;
		}
		if (userpilot.current === undefined) {
			if (named) {
				return;
			}
			userpilot.current = loadUserpilot(token);
		}
		userpilot.current.then(
			(started) => started.reload({ url: page }),
			() => {},
		);
	}, [token, page, named]);

	return null;
}
