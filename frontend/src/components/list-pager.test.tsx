import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import axe from "axe-core";
import { expect, test } from "vitest";
import { ListPager } from "@/components/list-pager";
import { act, renderWithQuery, screen, within } from "@/test/render";

async function renderPager(
	props: { page: number; total: number; pageSize: number },
	location = "/?search=wind",
) {
	const router = createRouter({
		routeTree: createRootRoute({ component: () => <ListPager {...props} /> }),
		history: createMemoryHistory({ initialEntries: [location] }),
	});
	const rendered = renderWithQuery(<RouterProvider router={router} />);
	await act(async () => router.load());
	return rendered;
}

const pages = () =>
	within(screen.getByRole("navigation", { name: "Pagination" }))
		.getAllByRole("link")
		.map((link) => [link.textContent, link.getAttribute("href")]);

test("a middle page shows the first and last pages, one either side, and an ellipsis for each gap", async () => {
	// Act
	await renderPager(
		{ page: 5, total: 130, pageSize: 10 },
		"/?search=wind&page=5",
	);

	// Assert
	expect(screen.getByText("41–50 of 130")).toBeVisible();
	expect(pages()).toEqual([
		["Previous", "/?search=wind&page=4"],
		["1", "/?search=wind"],
		["4", "/?search=wind&page=4"],
		["5", "/?search=wind&page=5"],
		["6", "/?search=wind&page=6"],
		["13", "/?search=wind&page=13"],
		["Next", "/?search=wind&page=6"],
	]);
	expect(
		screen
			.getAllByRole("link")
			.filter((link) => link.getAttribute("aria-current") === "page")
			.map((link) => link.textContent),
	).toEqual(["5"]);
	expect(
		within(screen.getByRole("navigation", { name: "Pagination" })).getAllByText(
			"More pages",
		),
	).toHaveLength(2);
	expect(
		screen.getAllByText("More pages")[0]?.closest("[aria-hidden]"),
	).toBeNull();
});

test("the first page has no gap to show and no previous page to open", async () => {
	// Act
	await renderPager({ page: 1, total: 130, pageSize: 48 });

	// Assert
	expect(screen.getByText("1–48 of 130")).toBeVisible();
	expect(pages().map(([text]) => text)).toEqual([
		"Previous",
		"1",
		"2",
		"3",
		"Next",
	]);
	expect(
		screen.getByRole("link", { name: "Go to previous page" }),
	).toHaveAttribute("aria-disabled", "true");
	expect(screen.queryByText("More pages")).toBeNull();
});

test("the last page counts to the total and has no next page", async () => {
	// Act
	await renderPager({ page: 3, total: 130, pageSize: 48 });

	// Assert
	expect(screen.getByText("97–130 of 130")).toBeVisible();
	expect(screen.getByRole("link", { name: "Go to next page" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("one page holds everything, so there is no pager", async () => {
	// Act
	await renderPager({ page: 1, total: 48, pageSize: 48 });

	// Assert
	expect(screen.queryByRole("navigation")).toBeNull();
	expect(screen.queryByText(/of 48/)).toBeNull();
});

test("passes an axe check", async () => {
	// Arrange
	const { container } = await renderPager(
		{ page: 5, total: 480, pageSize: 48 },
		"/?page=5",
	);

	// Act
	const { violations } = await axe.run(container);

	// Assert
	expect(violations).toEqual([]);
});
