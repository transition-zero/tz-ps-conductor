import {
	getGetVersionMockHandler,
	getGetVersionResponseMock,
} from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { renderWithRouter, screen, userEvent } from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const MAP = "/projects/Aurelia/networks/High%20wind%202030/map";
const open = vi.fn();

beforeEach(() => {
	vi.stubGlobal("open", open);
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
				framework: "PyPSA",
				version_id: "v1",
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: 1,
			}),
		),
		getGetVersionMockHandler(getGetVersionResponseMock({ version: "1.2.3" })),
	);
});

afterEach(() => {
	open.mockReset();
	vi.unstubAllGlobals();
});

async function openForm(location: string, kind: string) {
	await renderWithRouter({ initialLocation: location });
	await userEvent.click(
		await screen.findByRole("button", { name: "Feedback" }),
	);
	await userEvent.click(await screen.findByRole("button", { name: kind }));
}

async function send(kind: string, text: string) {
	await userEvent.type(screen.getByRole("textbox", { name: kind }), text);
	await userEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));
	const [url] = open.mock.calls[0] as [string];
	return new URL(url);
}

test("Report a bug opens a labelled issue naming the route pattern, not the project or network", async () => {
	// Arrange
	await openForm(MAP, "Report a bug");

	// Act
	const url = await send("Report a bug", "The map is blank");

	// Assert
	expect(url.pathname).toBe("/transition-zero/tz-ps-conductor/issues/new");
	expect(url.searchParams.get("title")).toBe("The map is blank");
	expect(url.searchParams.get("labels")).toBe("type:bug");
	const body = url.searchParams.get("body") ?? "";
	expect(body).toContain("- App version: 1.2.3");
	expect(body).toContain("- Web app");
	expect(body).toContain("- Page: /projects/$project/networks/$name/map");
	expect(body).toContain("- Framework: PyPSA");
	expect(body).toContain("- Language: en-GB");
	expect(body).not.toMatch(/Aurelia|High wind/);
	expect(await screen.findByText("Bug report opened on GitHub")).toBeVisible();
});

test("Report a bug without mentioning the page sends no page details", async () => {
	// Arrange
	await openForm(MAP, "Report a bug");
	await userEvent.click(screen.getByRole("checkbox"));

	// Act
	const url = await send("Report a bug", "The map is blank");

	// Assert
	expect(url.searchParams.get("body")).toBe("The map is blank");
});

test("Suggest an idea opens a discussion in the ideas category", async () => {
	// Arrange
	await openForm("/", "Suggest an idea");

	// Act
	const url = await send("Suggest an idea", "Compare two runs");

	// Assert
	expect(url.pathname).toBe("/transition-zero/tz-ps-conductor/discussions/new");
	expect(url.searchParams.get("category")).toBe("ideas");
	expect(url.searchParams.get("title")).toBe("Compare two runs");
});

test("Send feedback with a thumbs up opens a feedback discussion titled with it", async () => {
	// Arrange
	await openForm("/", "Send feedback");
	await userEvent.click(screen.getByRole("button", { name: "Like" }));

	// Act
	const url = await send("Send feedback", "The tabs are quick");

	// Assert
	expect(url.searchParams.get("category")).toBe("feedback");
	expect(url.searchParams.get("title")).toBe("👍 The tabs are quick");
});

test("Back returns from a form to the menu", async () => {
	// Arrange
	await openForm("/", "Report a bug");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Back" }));

	// Assert
	expect(
		await screen.findByRole("button", { name: "Suggest an idea" }),
	).toBeVisible();
	expect(screen.queryByRole("textbox")).toBeNull();
});

test.each([
	["Report a bug", [], { kind: "bug" }],
	["Suggest an idea", [], { kind: "idea" }],
	["Send feedback", [], { kind: "feedback", rating: "none" }],
	["Send feedback", ["Like"], { kind: "feedback", rating: "like" }],
	[
		"Send feedback",
		["Like", "Dislike"],
		{ kind: "feedback", rating: "dislike" },
	],
])(
	"%s rated %j sends feedback_opened with %j on Open on GitHub",
	async (kind, ratings, properties) => {
		// Arrange
		const track = startUserpilot();
		await openForm("/", kind);
		for (const rating of ratings)
			await userEvent.click(screen.getByRole("button", { name: rating }));
		expect(track).not.toHaveBeenCalled();

		// Act
		await send(kind, "Some words");

		// Assert
		expect(track.mock.calls).toEqual([["feedback_opened", properties]]);
	},
);
