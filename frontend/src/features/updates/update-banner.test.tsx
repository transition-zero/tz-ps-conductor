import { getGetVersionMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { AppVersion } from "@tz-ps-conductor/sdk/generated/model/appVersion";
import { afterEach, expect, test } from "vitest";
import { renderWithRouter, screen, userEvent } from "#/test/render";
import { server } from "#/test/server";

const RELEASE_PAGE =
	"https://github.com/transition-zero/tz-ps-composer/releases/tag/v1.2.5";

function serveVersion(overrides: Partial<AppVersion>) {
	server.use(
		getGetVersionMockHandler({
			version: "1.2.3",
			channel: "stable",
			newer_release: {
				version: "1.2.5",
				tag: "v1.2.5",
				url: RELEASE_PAGE,
			},
			...overrides,
		}),
	);
}

afterEach(() => {
	delete window.desktop;
});

test("a banner names the newer version, links its notes and gives the upgrade command", async () => {
	// Arrange
	serveVersion({});

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	const banner = await screen.findByRole("status", {
		name: "Update available",
	});
	expect(banner).toHaveTextContent("Conductor 1.2.5 is available");
	expect(
		screen.getByRole("link", { name: "Read the release notes" }),
	).toHaveAttribute("href", RELEASE_PAGE);
	expect(banner).toHaveTextContent(
		"gh release download v1.2.5 --repo transition-zero/tz-ps-composer --pattern '*.whl'",
	);
	expect(banner).toHaveTextContent(
		"uv tool install ./tz_ps_conductor-1.2.5-py3-none-any.whl",
	);
});

test("a nightly is installed from its tag and the wheel spelling of its version", async () => {
	// Arrange
	serveVersion({
		version: "1.2.4.dev20261001",
		channel: "nightly",
		newer_release: {
			version: "1.2.5.dev20261012",
			tag: "v1.2.5-nightly.20261012",
			url: RELEASE_PAGE,
		},
	});

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	const banner = await screen.findByRole("status", {
		name: "Update available",
	});
	expect(banner).toHaveTextContent("Conductor 1.2.5.dev20261012 is available");
	expect(banner).toHaveTextContent(
		"gh release download v1.2.5-nightly.20261012",
	);
	expect(banner).toHaveTextContent(
		"./tz_ps_conductor-1.2.5.dev20261012-py3-none-any.whl",
	);
});

test("no banner shows when nothing newer exists", async () => {
	// Arrange
	serveVersion({ newer_release: null });

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	await screen.findByRole("heading", { name: "Projects" });
	expect(
		screen.queryByRole("status", { name: "Update available" }),
	).not.toBeInTheDocument();
});

test("inside the desktop app the web banner is not shown", async () => {
	// Arrange
	serveVersion({});
	window.desktop = {};

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	await screen.findByRole("heading", { name: "Projects" });
	expect(
		screen.queryByRole("status", { name: "Update available" }),
	).not.toBeInTheDocument();
});

async function dismissTheBanner() {
	const shown = await renderWithRouter({ initialLocation: "/projects" });
	await userEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
	expect(
		screen.queryByRole("status", { name: "Update available" }),
	).not.toBeInTheDocument();
	shown.unmount();
}

test("a dismissed banner stays hidden on the next visit", async () => {
	// Arrange
	serveVersion({});
	await dismissTheBanner();

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	await screen.findByRole("heading", { name: "Projects" });
	expect(
		screen.queryByRole("status", { name: "Update available" }),
	).not.toBeInTheDocument();
});

test("a dismissed banner returns for a later version", async () => {
	// Arrange
	serveVersion({});
	await dismissTheBanner();
	serveVersion({
		newer_release: { version: "1.2.6", tag: "v1.2.6", url: RELEASE_PAGE },
	});

	// Act
	await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(
		await screen.findByRole("status", { name: "Update available" }),
	).toHaveTextContent("Conductor 1.2.6 is available");
});
