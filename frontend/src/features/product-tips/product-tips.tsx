import { useBlocker, useMatches } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { loadUserpilot, type Userpilot } from "./userpilot";

/** Userpilot is told the route's pattern, `/projects/$project`, never its path: a path
 * holds project and network names. The SDK records the address it starts on, so it
 * starts only on a route with no parameters, and a move to one with parameters waits
 * until it has started. If it does not start, the desktop app blocks it for the
 * session, so a late start cannot send the address it lands on. */
export function ProductTips() {
	const bridge = window.desktop?.productTips;
	const [token, setToken] = useState<string>();
	const userpilot = useRef<Promise<Userpilot>>(undefined);
	const [starting, setStarting] = useState(false);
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

	useBlocker({
		disabled: !starting,
		enableBeforeUnload: false,
		shouldBlockFn: async ({ next }) => {
			if (Object.keys(next.params).length > 0) {
				await userpilot.current?.catch(() => {});
			}
			return false;
		},
	});

	useEffect(() => {
		if (token === undefined || page === undefined) {
			return;
		}
		if (userpilot.current === undefined) {
			if (named) {
				return;
			}
			userpilot.current = loadUserpilot(token);
			setStarting(true);
			void userpilot.current
				.catch(() => bridge?.stop())
				.finally(() => setStarting(false));
		}
		userpilot.current.then(
			(started) => started.reload({ url: page }),
			() => {},
		);
	}, [token, page, named, bridge]);

	return null;
}
