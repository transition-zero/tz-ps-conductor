const SDK = "https://js.userpilot.io/sdk/latest.js";

export interface UserProperties {
	app_version: string;
	build: string;
}
const START_TIMEOUT_MS = 5_000;

export interface Userpilot {
	anonymous(user?: UserProperties): void;
	reload(page: { url: string }): void;
	track(event: string, properties?: object): void;
	/** -1 from the loader script; 1 once the SDK has started, by which time it has
	 * recorded the page's address. */
	initialized?: unknown;
}

declare global {
	interface Window {
		userpilot?: Userpilot;
		userpilotSettings?: object;
	}
}

/** Autocapture is off, as it would send the text of what is clicked, such as a
 * project's name. Settles once the SDK has started, not when `latest.js` loads: that
 * is a stub, which fetches the SDK itself later. */
export function loadUserpilot(
	token: string,
	user?: UserProperties,
): Promise<Userpilot> {
	return new Promise((resolve, reject) => {
		window.userpilotSettings = {
			token,
			pageview: "pathonly",
			auto_capture: { enabled: false },
		};
		let poll: ReturnType<typeof setInterval> | undefined;
		let failed = false;
		const fail = (error: Error) => {
			failed = true;
			clearInterval(poll);
			clearTimeout(giveUp);
			reject(error);
		};
		const giveUp = setTimeout(
			() => fail(new Error("Userpilot did not start")),
			START_TIMEOUT_MS,
		);
		const script = document.createElement("script");
		script.src = SDK;
		script.async = true;
		script.addEventListener("load", () => {
			if (failed) {
				return;
			}
			if (window.userpilot === undefined) {
				fail(new Error("Userpilot did not start"));
				return;
			}
			window.userpilot.anonymous(user);
			poll = setInterval(() => {
				const started = window.userpilot;
				if (started?.initialized === 1) {
					clearInterval(poll);
					clearTimeout(giveUp);
					resolve(started);
				}
			}, 50);
		});
		script.addEventListener("error", () =>
			fail(new Error("Userpilot did not load")),
		);
		document.head.append(script);
	});
}
