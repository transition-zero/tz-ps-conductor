import { expect, test } from "vitest";
import { useListComponentTypes } from "#/sdk/generated/registry/registry";
import { Button } from "#/ui/components/button";
import { renderWithQuery, screen } from "./render";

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
