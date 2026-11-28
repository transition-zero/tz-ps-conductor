import {
	useBlocker,
	useMatches,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { loadUserpilot, type Userpilot } from "./userpilot";

const noop = () => {};

const isEmpty = (record: object) => Object.keys(record).length === 0;

/** Userpilot is told the route's pattern, `/projects/$project`, never its path: a path
 * holds project and network names, and search text can hold any text. The SDK records
 * the address it starts on, so it starts only on a route with no parameters and no
 * search text, and a move to one with either waits until it has started. If it does
 * not start, the move waits until the desktop app has blocked it for the session, so a
 * late start cannot send the address it lands on; while blocking fails, the move is
 * refused and the next one tries again. */
export function ProductTips() {
	const bridge = window.desktop?.productTips;
	const [token, setToken] = useState<string>();
	const [userpilot, setUserpilot] = useState<Promise<Userpilot>>();
	const safe = useRef<Promise<unknown>>(undefined);
	const [starting, setStarting] = useState(false);
	const page = useMatches({
		select: (matches) => matches.at(-1)?.fullPath.replace(/(.)\/$/, "$1"),
	});
	// Each committed move, even within one pattern, is a page view. Read from the match,
	// not `resolvedLocation`, which changes a render apart from `page` and would report
	// the old pattern again.
	const visit = useMatches({
		select: (matches) => {
			const last = matches.at(-1);
			return last && `${last.pathname}?${JSON.stringify(last.search)}`;
		},
	});
	const router = useRouter();
	// The location the router is going to, not the page it last drew, which can lag it.
	const named = useRouterState({
		select: ({ location }) =>
			location.searchStr !== "" ||
			!isEmpty(router.getMatchedRoutes(location.pathname)[1]),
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

	const stopUserpilot = () => {
		safe.current = bridge?.stop();
		void safe.current?.then(() => setStarting(false), noop);
		return safe.current;
	};

	useBlocker({
		disabled: !starting,
		enableBeforeUnload: false,
		shouldBlockFn: async ({ action, next }) => {
			if (isEmpty(next.params) && isEmpty(next.search)) {
				return false;
			}
			// Back, Forward and Go have already put the address in the window, where a
			// start in progress can record it.
			if (action !== "PUSH" && action !== "REPLACE") {
				try {
					await stopUserpilot();
					return false;
				} catch {
					return true;
				}
			}
			try {
				await safe.current;
				return false;
			} catch {
				void stopUserpilot();
				return true;
			}
		},
	});

	useEffect(() => {
		if (token === undefined || userpilot !== undefined || named) {
			return;
		}
		const loading = loadUserpilot(token);
		setUserpilot(loading);
		setStarting(true);
		safe.current = loading.catch(() => bridge?.stop());
		void safe.current.then(() => setStarting(false), noop);
	}, [token, userpilot, named, bridge]);

	useEffect(() => {
		if (token === undefined || page === undefined || visit === undefined) {
			return;
		}
		userpilot?.then((started) => started.reload({ url: page }), noop);
	}, [token, userpilot, page, visit]);

	return null;
}
