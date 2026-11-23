import axe from "axe-core";
import { expect, test } from "vitest";
import { renderWithQuery, screen } from "@/test/render";
import {
	Command,
	CommandDialog,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/ui/command";

test("an open CommandDialog is a named, described dialog with no axe violations", async () => {
	// Act
	renderWithQuery(
		<CommandDialog open>
			<Command>
				<CommandInput aria-label="Search" />
				<CommandList>
					<CommandGroup heading="Navigate">
						<CommandItem>Home</CommandItem>
						<CommandItem>Projects</CommandItem>
					</CommandGroup>
				</CommandList>
			</Command>
		</CommandDialog>,
	);

	// Assert
	const dialog = screen.getByRole("dialog", { name: "Command palette" });
	expect(dialog).toHaveAccessibleDescription("Search for a command to run…");
	expect((await axe.run(dialog)).violations).toEqual([]);
});
