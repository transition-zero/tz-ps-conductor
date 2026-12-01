import { expect, test } from "vitest";
import { ExportMenuItems } from "@/features/networks/export-menu-items";
import { renderWithQuery, screen } from "@/test/render";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";

test("the export is disabled and Unavailable when the network's framework could not be read", async () => {
	// Arrange
	const framework = null;

	// Act
	renderWithQuery(
		<DropdownMenu open>
			<DropdownMenuTrigger>Menu</DropdownMenuTrigger>
			<DropdownMenuContent>
				<ExportMenuItems
					project="gb"
					name="zonal"
					framework={framework}
					drafted={false}
				/>
			</DropdownMenuContent>
		</DropdownMenu>,
	);

	// Assert
	const item = await screen.findByRole("menuitem", { name: /^Export/ });
	expect(item).toHaveTextContent("ExportUnavailable");
	expect(item).toHaveAttribute("aria-disabled", "true");
});
