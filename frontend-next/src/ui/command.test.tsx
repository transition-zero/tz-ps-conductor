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

test("an open CommandDialog names and describes its dialog, search box and results, with no axe violations", async () => {
	// Act
	renderWithQuery(
		<CommandDialog open>
			<Command>
				<CommandInput />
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
	expect(dialog).toHaveAccessibleDescription(
		"Search networks and projects, or go to a page.",
	);
	expect(screen.getByRole("combobox", { name: "Search" })).toBeInTheDocument();
	expect(screen.getByRole("listbox", { name: "Results" })).toBeInTheDocument();
	expect((await axe.run(dialog)).violations).toEqual([]);
});
