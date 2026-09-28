import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { listNetworks } from "#/sdk/generated/networks/networks";
import { useListComponentTypes } from "#/sdk/generated/registry/registry";
import { Button } from "#/ui/components/button";
import { renderWithQuery, renderWithRouter, screen } from "./render";
import { server } from "./server";

test("renders a shadcn component", async () => {
	renderWithQuery(<Button>Run scenario</Button>);

	expect(
		await screen.findByRole("button", { name: "Run scenario" }),
	).toBeInTheDocument();
});

test("a generated query hook resolves against the generated MSW handlers", async () => {
	function ComponentTypes() {
		const { data, isPending } = useListComponentTypes();
		return (
			<p>{isPending ? "loading" : `types: ${data ? "loaded" : "none"}`}</p>
		);
	}

	renderWithQuery(<ComponentTypes />);

	expect(await screen.findByText("types: loaded")).toBeInTheDocument();
});

test("a failed request rejects with the problem document the hooks declare", async () => {
	server.use(
		http.get("*/projects/:project/networks", () =>
			HttpResponse.json(
				{
					type: "/problems/project-not-found",
					title: "Project not found",
					status: 404,
					detail: "no project 'acme'",
				},
				{
					status: 404,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);

	await expect(listNetworks("acme")).rejects.toMatchObject({
		name: "ApiError",
		status: 404,
		body: { type: "/problems/project-not-found", detail: "no project 'acme'" },
	});
});

test("renderWithRouter runs the app's router, not one with the library's defaults", async () => {
	// Act
	const { router } = await renderWithRouter({ initialLocation: "/projects" });

	// Assert
	expect(router.options).toMatchObject({
		defaultPendingMs: 0,
		defaultPendingMinMs: 0,
		defaultPreload: "intent",
		defaultPreloadStaleTime: 0,
		scrollRestoration: true,
	});
});
