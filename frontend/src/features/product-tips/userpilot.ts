const SDK = "https://js.userpilot.io/sdk/latest.js";

export interface Userpilot {
	anonymous(): void;
	reload(page: { url: string }): void;
}

declare global {
	interface Window {
		userpilot?: Userpilot;
		userpilotSettings?: object;
	}
}

/** Autocapture is off, as it would send the text of what is clicked, such as a
 * project's name. */
export function loadUserpilot(token: string): Promise<Userpilot> {
	return new Promise((resolve, reject) => {
		window.userpilotSettings = {
			token,
			pageview: "pathonly",
			auto_capture: { enabled: false },
		};
		const script = document.createElement("script");
		script.src = SDK;
		script.async = true;
		script.addEventListener("load", () => {
			const userpilot = window.userpilot;
			if (userpilot === undefined) {
				reject(new Error("Userpilot did not start"));
				return;
			}
			userpilot.anonymous();
			resolve(userpilot);
		});
		script.addEventListener("error", () =>
			reject(new Error("Userpilot did not load")),
		);
		document.head.append(script);
	});
}
