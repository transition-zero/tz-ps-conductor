import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { DesktopProductTips } from "#/features/updates/desktop-bridge";
import { renderWithRouter, waitFor } from "#/test/render";
import { loadUserpilot } from "./userpilot";

const SDK = "https://js.userpilot.io/sdk/latest.js";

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
	return { tell: (next: string | undefined) => act(() => tell(next)), stop };
}

async function loadSdk() {
	const userpilot = {
		anonymous: vi.fn(),
		reload: vi.fn(),
		track: vi.fn(),
		initialized: undefined as unknown,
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
	delete window.userpilot;
	delete window.userpilotSettings;
});

test("starts Userpilot anonymously, without autocapture, and tells it each page's pattern", async () => {
	// Arrange
	inDesktopApp("NX-test");

	// Act
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	const userpilot = await startSdk();
	await act(() =>
		router.navigate({
			to: "/projects/$project",
			params: { project: "Iberia 2035" },
		}),
	);

	// Assert
	expect(window.userpilotSettings).toEqual({
		token: "NX-test",
		pageview: "pathonly",
		auto_capture: { enabled: false },
	});
	expect(userpilot.anonymous).toHaveBeenCalledOnce();
	await waitFor(() =>
		expect(userpilot.reload.mock.calls).toEqual([
			[{ url: "/projects" }],
			[{ url: "/projects/$project" }],
		]),
	);
});

test("a move to a page with a name waits until Userpilot has started", async () => {
	// Arrange
	inDesktopApp("NX-test");
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	const userpilot = await loadSdk();
	const moved = router.navigate({
		to: "/projects/$project",
		params: { project: "Iberia 2035" },
	});
	await act(async () => {});
	expect(router.state.location.pathname).toBe("/projects");

	// Act
	userpilot.initialized = 1;
	await act(() => moved);

	// Assert
	expect(router.state.location.pathname).toBe("/projects/Iberia 2035");
	expect(userpilot.reload).toHaveBeenNthCalledWith(1, { url: "/projects" });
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
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	await loadSdk();
	const moved = router.navigate({
		to: "/projects/$project",
		params: { project: "Iberia 2035" },
	});
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	expect(desktop.stop).toHaveBeenCalledOnce();
	expect(router.state.location.pathname).toBe("/projects");

	// Act
	stopped();
	await act(() => moved);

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

test("a move to a page with a name is refused while blocking Userpilot fails, and retries it", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const desktop = inDesktopApp("NX-test");
	desktop.stop.mockImplementationOnce(() =>
		Promise.reject(new Error("refused")),
	);
	const { router } = await renderWithRouter({ initialLocation: "/projects" });
	await loadSdk();
	const to = "/projects/$project";
	const params = { project: "Iberia 2035" };
	void router.navigate({ to, params });
	await act(() => vi.advanceTimersByTimeAsync(5_000));
	await waitFor(() => expect(desktop.stop).toHaveBeenCalledTimes(2));
	expect(router.state.location.pathname).toBe("/projects");

	// Act
	await act(() => router.navigate({ to, params }));

	// Assert
	expect(router.state.location.pathname).toBe("/projects/Iberia 2035");
});

test("waits for a page with no name in its address before starting", async () => {
	// Arrange
	inDesktopApp("NX-test");
	const { router } = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035",
	});
	await act(async () => {});
	expect(sdkScripts()).toHaveLength(0);

	// Act
	await act(() => router.navigate({ to: "/projects" }));
	const userpilot = await startSdk();

	// Assert
	await waitFor(() =>
		expect(userpilot.reload).toHaveBeenCalledWith({ url: "/projects" }),
	);
});

test("loads nothing until the desktop app gives a token, then loads at once", async () => {
	// Arrange
	const desktop = inDesktopApp(undefined);
	await renderWithRouter({ initialLocation: "/projects" });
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
	await renderWithRouter({ initialLocation: "/projects" });
	await act(async () => {});

	// Assert
	expect(sdkScripts()).toHaveLength(0);
	expect(window.userpilotSettings).toBeUndefined();
});
