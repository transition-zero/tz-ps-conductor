import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, renderWithQuery, screen, userEvent } from "#/test/render";
import { AppShell } from "./app-shell";

const GROUP_PX = 1000;

// jsdom lays nothing out and never fires a ResizeObserver, so the panel library
// can convert no size and never calls onResize. Each panel reports its share of a
// 1000px group from its flex-grow (an equal share until the library has laid the
// group out in percentages), and `settle()` delivers the resize callbacks.
let observers: { callback: ResizeObserverCallback; targets: Set<Element> }[] =
	[];

beforeEach(() => {
	observers = [];
	vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
		function (this: HTMLElement) {
			if (!this.hasAttribute("data-panel") || !this.parentElement) {
				return 0;
			}
			const panels = [
				...this.parentElement.querySelectorAll<HTMLElement>(
					":scope > [data-panel]",
				),
			];
			const total = panels.reduce(
				(sum, p) => sum + Number(p.style.flexGrow),
				0,
			);
			return Math.abs(total - 100) < 0.01
				? (Number(this.style.flexGrow) / 100) * GROUP_PX
				: GROUP_PX / panels.length;
		},
	);
	vi.stubGlobal(
		"ResizeObserver",
		class {
			private readonly entry;
			constructor(callback: ResizeObserverCallback) {
				this.entry = { callback, targets: new Set<Element>() };
				observers.push(this.entry);
			}
			observe(target: Element) {
				this.entry.targets.add(target);
			}
			unobserve(target: Element) {
				this.entry.targets.delete(target);
			}
			disconnect() {
				this.entry.targets.clear();
			}
		},
	);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function settle() {
	act(() => {
		for (const { callback, targets } of observers) {
			const entries = [...targets].map(
				(target) =>
					({ target, borderBoxSize: [{}] }) as unknown as ResizeObserverEntry,
			);
			callback(entries, {} as ResizeObserver);
		}
	});
}

function renderShell() {
	const result = renderWithQuery(
		<AppShell brand="Conductor" rail="Rail" breadcrumbs={null} actions={null}>
			Body
		</AppShell>,
	);
	settle();
	return result;
}

function railWidth() {
	const rail = document.querySelector<HTMLElement>('[data-panel][id="rail"]');
	return Math.round((Number(rail?.style.flexGrow) / 100) * GROUP_PX);
}

test("expanding after a reload in the collapsed state restores the open width", async () => {
	// Arrange
	const first = renderShell();
	// The harness cannot drag the handle; this is the width a drag would have saved.
	localStorage.setItem("shell:rail-width", "300");
	await userEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
	settle();
	first.unmount();
	renderShell();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Show sidebar" }));

	// Assert
	expect(railWidth()).toBe(300);
});

test("a collapsed rail survives a reload when localStorage refuses writes", async () => {
	// Arrange
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new DOMException("full", "QuotaExceededError");
	});
	const first = renderShell();
	await userEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
	settle();
	first.unmount();

	// Act
	renderShell();

	// Assert
	expect(
		screen.getByRole("button", { name: "Show sidebar" }),
	).toBeInTheDocument();
});

test("toggling the rail with Ctrl+B writes no cookie", async () => {
	// Arrange
	renderShell();
	const cookies = vi.spyOn(document, "cookie", "set");

	// Act
	await userEvent.keyboard("{Control>}b{/Control}");
	settle();

	// Assert
	expect(cookies).not.toHaveBeenCalled();
});

test("Ctrl+B and Cmd+B toggle the rail", async () => {
	// Arrange
	renderShell();
	const toggle = () => screen.getByRole("button", { name: /sidebar$/ });
	const before = toggle().getAttribute("aria-expanded");

	// Act
	await userEvent.keyboard("{Control>}b{/Control}");
	settle();

	// Assert
	expect(toggle().getAttribute("aria-expanded")).not.toBe(before);

	// Act
	await userEvent.keyboard("{Meta>}b{/Meta}");
	settle();

	// Assert
	expect(toggle().getAttribute("aria-expanded")).toBe(before);
});

test("the toggle button names its shortcut", () => {
	// Arrange
	renderShell();

	// Act
	const toggle = screen.getByRole("button", { name: /sidebar$/ });

	// Assert
	expect(toggle).toHaveAttribute("aria-keyshortcuts", "Control+B Meta+B");
});
