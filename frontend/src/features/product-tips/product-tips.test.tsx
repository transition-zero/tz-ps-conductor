import { getGetVersionMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getGetProjectMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { act, renderWithRouter, waitFor } from "@/test/render";
import { server } from "@/test/server";
import type { DesktopProductTips } from "./desktop-bridge";
import { EVENT_PREFIX } from "./track";
import { loadUserpilot } from "./userpilot";

const SDK = "https://js.userpilot.io/sdk/latest.js";
const IBERIA = { to: "/projects/$project", params: { project: "Iberia 2035" } };

function sdkScripts() {
	return document.head.querySelectorAll(`script[src="${SDK}"]`);
}

function inDesktopApp(token: string | undefined) {
	let tell: (token: string | undefined) => void = () => {};
	const stop = vi.fn(() => Promise.resolve());
	const productTips: DesktopProductTips = {
		token: () => Promise.resolve(token),
		onTokenChange: (listener) => {
			tell = listener;
			return () => {};
		},
		stop,
	};
	window.desktop = { productTips };
	server.use(
		getGetVersionMockHandler({
			version: "1.0.1rc2",
			channel: "rc",
			newer_release: null,
		}),
	);
	return {
		tell: (next: string | undefined) => act(async () => tell(next)),
		stop,
	};
}

// As the real loader: `initialized` is -1 until the SDK starts, and `reload` records no
// view for a URL equal to the last one it recorded.
async function loadSdk() {
	const views: string[] = [];
	const userpilot = {
		anonymous: vi.fn(),
		reload: vi.fn(({ url }: { url: string }) => {
			if (views.at(-1) !== url) views.push(url);
		}),
		track: vi.fn(),
		initialized: -1,
		views,
	};
	await waitFor(() => expect(sdkScripts()).toHaveLength(1));
	window.userpilot = userpilot;
	await act(async () => {
		sdkScripts()[0]?.dispatchEvent(new Event("load"));
	});
	return userpilot;
}

async function startSdk() {
	const userpilot = await loadSdk();
	userpilot.initialized = 1;
	return userpilot;
}

afterEach(() => {
	vi.useRealTimers();
	for (const script of sdkScripts()) {
		script.remove();
	}
	delete window.desktop;
	delete window.userpilotSettings;
});

test("starts Userpilot anonymously, without autocapture, and tells it each page's pattern", async () => {
	// Arrange
	inDesktopApp("NX-test");

	// Act
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const userpilot = await startSdk();
	await act(async () => router.navigate(IBERIA));

	// Assert
	expect(window.userpilotSettings).toEqual({
		token: "NX-test",
		pageview: "pathonly",
		auto_capture: { enabled: false },
	});
	expect(userpilot.anonymous.mock.calls).toEqual([
		[{ app_version: "1.0.1rc2", build: "rc" }],
	]);
	await waitFor(() =>
		expect(userpilot.reload.mock.calls).toEqual([
			[{ url: "/" }],
			[{ url: "/projects/$project" }],
		]),
	);
});

test("starts Userpilot without the app's version when the server cannot say it", async () => {
	// Arrange
	inDesktopApp("NX-test");
	server.use(
		http.get("*/version", () => HttpResponse.json({}, { status: 503 })),
	);

	// Act
	await renderWithRouter({ initialLocation: "/" });
	const userpilot = await startSdk();

	// Assert
	expect(userpilot.anonymous.mock.calls).toEqual([[undefined]]);
});

test.each([
	["a name in its address", "/projects/Iberia%202035"],
	["search text", "/projects?search=Iberia"],
	["an address the app does not know", "/Iberia/2035"],
])(
	"does not start on a page with %s, and starts on the next page with neither",
	async (_, initialLocation) => {
		// Arrange
		inDesktopApp("NX-test");
		const { router } = await renderWithRouter({ initialLocation });
		await act(async () => {});
		expect(sdkScripts()).toHaveLength(0);

		// Act
		await act(async () => router.navigate({ to: "/projects" }));
		const userpilot = await startSdk();

		// Assert
		await waitFor(() =>
			expect(userpilot.reload).toHaveBeenCalledWith({ url: "/projects" }),
		);
	},
);

test.each([
	["a name in its address", "/projects/Iberia%202035"],
	["search text", "/projects?search=Iberia"],
	["search text the page does not read", "/projects?foo=Iberia"],
])(
	"a move to a page with %s waits, with the window's address unchanged, until Userpilot has started",
	async (_, href) => {
		// Arrange
		inDesktopApp("NX-test");
		const { router } = await renderWithRouter({
			initialLocation: "/",
			browser: true,
		});
		const userpilot = await loadSdk();
		const moved = router.navigate({ href });
		await act(async () => {});
		expect(window.location.pathname).toBe("/");
		expect(window.location.search).toBe("");

		// Act
		userpilot.initialized = 1;
		await act(async () => moved);

		// Assert
		expect(window.location.pathname + window.location.search).toBe(href);
		expect(userpilot.reload).toHaveBeenNthCalledWith(1, { url: "/" });
	},
);

test("Userpilot records one view per pattern, so a move between two pages of one pattern records none", async () => {
	// Arrange
	inDesktopApp("NX-test");
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const userpilot = await startSdk();
	await act(async () => router.navigate(IBERIA));
	await waitFor(() =>
		expect(userpilot.views).toEqual(["/", "/projects/$project"]),
	);

	// Act
	await act(async () =>
		router.navigate({ ...IBERIA, params: { project: "Baltic 2040" } }),
	);

	// Assert
	await waitFor(() => expect(userpilot.reload).toHaveBeenCalledTimes(3));
	expect(userpilot.views).toEqual(["/", "/projects/$project"]);
});

test("a move that changes only the search text records no view", async () => {
	// Arrange
	inDesktopApp("NX-test");
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const userpilot = await startSdk();
	await act(async () => router.navigate(IBERIA));
	await waitFor(() => expect(userpilot.reload).toHaveBeenCalledTimes(2));

	// Act
	await act(async () =>
		router.navigate({ ...IBERIA, search: { search: "solar" } }),
	);

	// Assert
	await waitFor(() => expect(userpilot.reload).toHaveBeenCalledTimes(3));
	expect(userpilot.views).toEqual(["/", "/projects/$project"]);
});

test("a move to a page with neither a name nor search text goes ahead while Userpilot is starting", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const desktop = inDesktopApp("NX-test");
	const { router } = await renderWithRouter({ initialLocation: "/" });
	await loadSdk();

	// Act
	void router.navigate({ to: "/projects" });
	await act(async () => vi.advanceTimersByTimeAsync(1_000));

	// Assert
	expect(router.state.location.href).toBe("/projects");
	expect(desktop.stop).not.toHaveBeenCalled();
});

test.each([
	["a name", "/projects/Iberia%202035", "/projects/Iberia 2035", ""],
	["search text", "/projects?search=Iberia", "/projects", "?search=Iberia"],
])(
	"going back to a page with %s while Userpilot is starting blocks it for the session before the move goes ahead",
	async (_, initialLocation, pathname, searchStr) => {
		// Arrange
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const desktop = inDesktopApp("NX-test");
		let stopped = () => {};
		desktop.stop.mockReturnValueOnce(
			new Promise((resolve) => {
				stopped = resolve;
			}),
		);
		const { router } = await renderWithRouter({
			initialLocation,
			browser: true,
		});
		await act(async () => router.navigate({ to: "/" }));
		await loadSdk();
		act(() => window.history.back());
		await act(async () => vi.advanceTimersByTimeAsync(1_000));
		expect(desktop.stop).toHaveBeenCalledOnce();
		expect(router.state.location.href).toBe("/");

		// Act
		stopped();

		// Assert
		await waitFor(() => expect(router.state.location.pathname).toBe(pathname));
		expect(router.state.location.searchStr).toBe(searchStr);
	},
);

test("a move to a page with a name made as the script is added waits until Userpilot has started", async () => {
	// Arrange
	const desktop = inDesktopApp(undefined);
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const append = document.head.append.bind(document.head);
	vi.spyOn(document.head, "append").mockImplementationOnce((...nodes) => {
		append(...nodes);
		void router.navigate(IBERIA);
	});

	// Act
	await desktop.tell("NX-test");
	const userpilot = await loadSdk();

	// Assert
	expect(router.state.location.href).toBe("/");
	userpilot.initialized = 1;
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/Iberia 2035"),
	);
});

test("does not start while the router is moving to a page with a name, though it still draws the last page", async () => {
	// Arrange
	server.use(getGetProjectMockHandler(() => new Promise(() => {})));
	const desktop = inDesktopApp(undefined);
	const { router } = await renderWithRouter({ initialLocation: "/" });
	void router.navigate(IBERIA);
	await act(async () => {});
	expect(router.state.location.pathname).toBe("/projects/Iberia 2035");

	// Act
	await desktop.tell("NX-test");

	// Assert
	expect(sdkScripts()).toHaveLength(0);
});

test("tells Userpilot only of the page it is on when it starts, not of pages left while it started", async () => {
	// Arrange
	inDesktopApp("NX-test");
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const userpilot = await loadSdk();
	await act(async () => router.navigate({ to: "/projects" }));

	// Act
	userpilot.initialized = 1;

	// Assert
	await waitFor(() => expect(userpilot.reload).toHaveBeenCalled());
	expect(userpilot.reload.mock.calls).toEqual([[{ url: "/projects" }]]);
});

test("tells Userpilot once of a page left and come back to while it started", async () => {
	// Arrange
	inDesktopApp("NX-test");
	const { router } = await renderWithRouter({ initialLocation: "/" });
	const userpilot = await loadSdk();
	await act(async () => router.navigate({ to: "/projects" }));
	await act(async () => router.navigate({ to: "/" }));

	// Act
	userpilot.initialized = 1;

	// Assert
	await waitFor(() => expect(userpilot.reload).toHaveBeenCalled());
	await act(async () => {});
	expect(userpilot.reload.mock.calls).toEqual([[{ url: "/" }]]);
});

test("going back to a page with a name is undone while turning Userpilot off fails, and the next move tries again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const desktop = inDesktopApp("NX-test");
	desktop.stop.mockImplementationOnce(() =>
		Promise.reject(new Error("refused")),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
		browser: true,
	});
	await act(async () => router.navigate({ to: "/" }));
	await loadSdk();
	act(() => window.history.back());
	await act(async () => vi.advanceTimersByTimeAsync(1_000));
	expect(desktop.stop).toHaveBeenCalledOnce();
	expect(router.state.location.href).toBe("/");
	expect(window.location.pathname).toBe("/");

	// Act
	act(() => window.history.back());
	await act(async () => vi.advanceTimersByTimeAsync(1_000));

	// Assert
	expect(desktop.stop).toHaveBeenCalledTimes(2);
	await waitFor(() =>
		expect(router.state.location.pathname).toBe("/projects/Iberia 2035"),
	);
	expect(window.location.pathname).toBe("/projects/Iberia%202035");
});

test("a move held while Userpilot starts is dropped once a newer move has gone ahead", async () => {
	// Arrange
	inDesktopApp("NX-test");
	const { router } = await renderWithRouter({
		initialLocation: "/",
		browser: true,
	});
	const userpilot = await loadSdk();
	void router.navigate(IBERIA);
	await act(async () => {});
	await act(async () => router.navigate({ to: "/projects" }));

	// Act
	userpilot.initialized = 1;
	await waitFor(() =>
		expect(userpilot.reload).toHaveBeenCalledWith({ url: "/projects" }),
	);
	await act(async () => {});

	// Assert
	expect(window.location.pathname).toBe("/projects");
	expect(router.state.location.pathname).toBe("/projects");
});

test("a Userpilot that does not start is blocked for the session before the move goes ahead", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const desktop = inDesktopApp("NX-test");
	let stopped = () => {};
	desktop.stop.mockReturnValueOnce(
		new Promise((resolve) => {
			stopped = resolve;
		}),
	);
	const { router } = await renderWithRouter({ initialLocation: "/" });
	await loadSdk();
	const moved = router.navigate(IBERIA);
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	expect(desktop.stop).toHaveBeenCalledOnce();
	expect(router.state.location.pathname).toBe("/");

	// Act
	stopped();
	await act(async () => moved);

	// Assert
	expect(router.state.location.pathname).toBe("/projects/Iberia 2035");
});

test("a move to a page with a name is refused while blocking Userpilot fails, and retries it", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const desktop = inDesktopApp("NX-test");
	desktop.stop.mockImplementationOnce(() =>
		Promise.reject(new Error("refused")),
	);
	const { router } = await renderWithRouter({ initialLocation: "/" });
	await loadSdk();
	void router.navigate(IBERIA);
	await act(async () => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() => expect(desktop.stop).toHaveBeenCalledTimes(2));
	expect(router.state.location.pathname).toBe("/");

	// Act
	await act(async () => router.navigate(IBERIA));

	// Assert
	expect(router.state.location.pathname).toBe("/projects/Iberia 2035");
});

test("a load after Userpilot was given up on neither identifies the visitor nor polls again", async () => {
	// Arrange
	vi.useFakeTimers();
	const started = loadUserpilot("NX-test");
	const failure = expect(started).rejects.toThrow("did not start");
	await vi.advanceTimersByTimeAsync(5_000);
	await failure;
	const userpilot = {
		anonymous: vi.fn(),
		reload: vi.fn(),
		track: vi.fn(),
		initialized: 1,
	};
	window.userpilot = userpilot;

	// Act
	sdkScripts()[0]?.dispatchEvent(new Event("load"));
	await vi.advanceTimersByTimeAsync(1_000);

	// Assert
	expect(userpilot.anonymous).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});

test("loads nothing until the desktop app gives a token, then loads at once", async () => {
	// Arrange
	const desktop = inDesktopApp(undefined);
	await renderWithRouter({ initialLocation: "/" });
	await act(async () => {});
	expect(sdkScripts()).toHaveLength(0);

	// Act
	await desktop.tell("NX-test");

	// Assert
	await waitFor(() => expect(sdkScripts()).toHaveLength(1));
});

test("loads nothing outside the desktop app", async () => {
	// Arrange
	delete window.desktop;

	// Act
	await renderWithRouter({ initialLocation: "/" });
	await act(async () => {});

	// Assert
	expect(sdkScripts()).toHaveLength(0);
	expect(window.userpilotSettings).toBeUndefined();
});

test("usage data turned on while the page is open is sent once Userpilot has started", async () => {
	// Arrange
	const desktop = inDesktopApp(undefined);
	await renderWithRouter({ initialLocation: "/" });
	await act(async () => {});

	// Act
	await desktop.tell("NX-test");
	const userpilot = await startSdk();

	// Assert
	await waitFor(() =>
		expect(userpilot.track).toHaveBeenCalledWith(
			`${EVENT_PREFIX}usage_data_turned_on`,
		),
	);
});

test("a page that opens with usage data on says nothing of turning it on", async () => {
	// Arrange
	inDesktopApp("NX-test");
	const takeStartFailure = vi.fn(() => Promise.resolve(undefined));
	Object.assign(window.desktop?.productTips ?? {}, { takeStartFailure });

	// Act
	await renderWithRouter({ initialLocation: "/" });
	const userpilot = await startSdk();

	// Assert
	await waitFor(() => expect(takeStartFailure).toHaveBeenCalled());
	expect(userpilot.track).not.toHaveBeenCalledWith(
		`${EVENT_PREFIX}usage_data_turned_on`,
	);
});

test("a start that failed before this one is sent once Userpilot has started, and taken once", async () => {
	// Arrange
	inDesktopApp("NX-test");
	const takeStartFailure = vi.fn(() => Promise.resolve("backend_timeout"));
	Object.assign(window.desktop?.productTips ?? {}, { takeStartFailure });
	await renderWithRouter({ initialLocation: "/" });
	expect(takeStartFailure).not.toHaveBeenCalled();

	// Act
	const userpilot = await startSdk();

	// Assert
	await waitFor(() =>
		expect(userpilot.track).toHaveBeenCalledWith(
			`${EVENT_PREFIX}last_start_failed`,
			{ stage: "backend_timeout" },
		),
	);
	expect(takeStartFailure).toHaveBeenCalledTimes(1);
});

test("the theme in use is sent once Userpilot has started, and not again on the next page", async () => {
	// Arrange
	localStorage.setItem("vite-ui-theme", "dark");
	inDesktopApp("NX-test");
	const { router } = await renderWithRouter({ initialLocation: "/" });

	// Act
	const userpilot = await startSdk();
	await waitFor(() =>
		expect(userpilot.track).toHaveBeenCalledWith(
			`${EVENT_PREFIX}theme_in_use`,
			{ theme: "dark", shows: "dark" },
		),
	);
	await act(async () => router.navigate({ to: "/projects" }));

	// Assert
	expect(
		userpilot.track.mock.calls.filter(
			([name]) => name === `${EVENT_PREFIX}theme_in_use`,
		),
	).toHaveLength(1);
});
