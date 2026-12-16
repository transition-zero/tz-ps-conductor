import { useMutation, useQuery } from "@tanstack/react-query";
import {
	useBlocker,
	useMatches,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { getGetVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import {
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useTheme } from "@/components/theme-provider";
import { track } from "./track";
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
	const appVersion = useQuery({
		...getGetVersionQueryOptions(),
		retry: false,
		enabled: token !== undefined,
	});
	const { mutate: takeStartFailure } = useMutation({
		mutationKey: ["desktop", "product-tips", "start-failure"],
		mutationFn: async () => bridge?.takeStartFailure?.(),
		networkMode: "always",
		retry: false,
		onSuccess: (stage) => {
			if (stage !== undefined) {
				track("last_start_failed", { stage });
			}
		},
	});
	const safe = useRef<Promise<unknown>>(undefined);
	// A ref, not state, so the blocker holds a move made before React renders again.
	const starting = useRef(false);
	// The desktop app tells the page only of a token it gains; losing one reloads it.
	const turnedOn = useRef(false);
	const moves = useRef(0);
	const page = useMatches({
		select: (matches) => matches.at(-1)?.fullPath.replace(/(.)\/$/, "$1"),
	});
	// Each committed move calls `reload`, though the SDK records no view for a URL equal
	// to the last, so a move within one pattern sends none. Read from the match, not
	// `resolvedLocation`, which changes a render apart from `page` and would report the
	// old pattern again.
	const visit = useMatches({
		select: (matches) => {
			const last = matches.at(-1);
			return last && `${last.pathname}?${JSON.stringify(last.search)}`;
		},
	});
	const router = useRouter();
	const { theme } = useTheme();
	const reportTheme = useEffectEvent(() =>
		track("theme_in_use", {
			theme,
			shows: document.documentElement.classList.contains("dark")
				? "dark"
				: "light",
		}),
	);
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
		const stop = bridge.onTokenChange((next) => {
			turnedOn.current = true;
			setToken(next);
		});
		return () => {
			live = false;
			stop();
		};
	}, [bridge]);

	const stopUserpilot = () => {
		safe.current = bridge?.stop();
		void safe.current?.then(() => {
			starting.current = false;
		}, noop);
		return safe.current;
	};

	useBlocker({
		disabled: bridge === undefined,
		enableBeforeUnload: false,
		shouldBlockFn: async ({ action, next }) => {
			moves.current += 1;
			const move = moves.current;
			if (!starting.current || (isEmpty(next.params) && isEmpty(next.search))) {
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
				// A move made while this one waited has gone ahead; this one must not undo it.
				return move !== moves.current;
			} catch {
				void stopUserpilot();
				return true;
			}
		},
	});

	// Before paint, so no click lands between the token's render and the blocker arming.
	useLayoutEffect(() => {
		if (
			token === undefined ||
			userpilot !== undefined ||
			named ||
			appVersion.isPending
		) {
			return;
		}
		starting.current = true;
		// Set before the script is added, so a move made as it is added waits for it.
		let settle: (outcome: Promise<unknown>) => void = noop;
		safe.current = new Promise((resolve) => {
			settle = resolve;
		});
		const loading = loadUserpilot(
			token,
			appVersion.data && {
				app_version: appVersion.data.version,
				build: appVersion.data.channel,
			},
		);
		setUserpilot(loading);
		settle(loading.catch(() => bridge?.stop()));
		void safe.current.then(() => {
			starting.current = false;
		}, noop);
	}, [token, userpilot, named, bridge, appVersion.isPending, appVersion.data]);

	useEffect(() => {
		let current = true;
		userpilot?.then(() => {
			if (current) reportTheme();
		}, noop);
		return () => {
			current = false;
		};
	}, [userpilot]);

	useEffect(() => {
		if (userpilot === undefined) {
			return;
		}
		let current = true;
		userpilot
			.then(() => {
				if (!current) {
					return;
				}
				if (turnedOn.current) {
					turnedOn.current = false;
					track("usage_data_turned_on");
				}
				takeStartFailure();
			})
			.catch(noop);
		return () => {
			current = false;
		};
	}, [userpilot, takeStartFailure]);

	useEffect(() => {
		if (token === undefined || page === undefined || visit === undefined) {
			return;
		}
		let current = true;
		userpilot?.then((started) => {
			if (current) {
				started.reload({ url: page });
			}
		}, noop);
		return () => {
			current = false;
		};
	}, [token, userpilot, page, visit]);

	return null;
}
