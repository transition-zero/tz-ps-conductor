import type { Meta, StoryObj } from "@storybook/react-vite";
import { ColumnsIcon, MapIcon } from "@transitionzero/ui/icons";
import { useState } from "react";
import { expect, fn, userEvent } from "storybook/test";
import { ToggleGroup, ToggleGroupItem } from "./toggle-group";

function Segmented({
	onValueChange,
}: {
	onValueChange: (value: string[]) => void;
}) {
	const [value, setValue] = useState(["map"]);
	return (
		<ToggleGroup
			variant="segmented"
			aria-label="View"
			value={value}
			onValueChange={(next) => {
				if (next.length === 0) return;
				setValue(next);
				onValueChange(next);
			}}
		>
			<ToggleGroupItem value="map" aria-label="Map">
				<MapIcon />
			</ToggleGroupItem>
			<ToggleGroupItem value="split" aria-label="Split">
				<ColumnsIcon />
			</ToggleGroupItem>
		</ToggleGroup>
	);
}

const meta = {
	component: Segmented,
	tags: ["draft"],
	args: { onValueChange: fn() },
} satisfies Meta<typeof Segmented>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		const group = canvas.getByRole("group", { name: "View" });

		await expect(group.getBoundingClientRect().height).toBe(40);
	},
};

export const Text: Story = {
	render: () => (
		<ToggleGroup variant="segmented" defaultValue={["all"]} aria-label="Level">
			<ToggleGroupItem value="all">All</ToggleGroupItem>
			<ToggleGroupItem value="info">Info</ToggleGroupItem>
			<ToggleGroupItem value="warn">Warn</ToggleGroupItem>
			<ToggleGroupItem value="error">Error</ToggleGroupItem>
		</ToggleGroup>
	),
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const map = canvas.getByRole("button", { name: "Map" });
		const split = canvas.getByRole("button", { name: "Split" });

		await userEvent.tab();
		await expect(map).toHaveFocus();
		await expect(map).toHaveAttribute("aria-pressed", "true");

		await userEvent.keyboard("{ArrowRight}");
		await expect(split).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(split).toHaveAttribute("aria-pressed", "true");
		await expect(map).toHaveAttribute("aria-pressed", "false");
		await expect(args.onValueChange).toHaveBeenLastCalledWith(["split"]);

		await userEvent.keyboard(" ");
		await expect(split).toHaveAttribute("aria-pressed", "true");

		await userEvent.keyboard("{ArrowLeft}");
		await expect(map).toHaveFocus();
		await userEvent.keyboard(" ");
		await expect(map).toHaveAttribute("aria-pressed", "true");
		await expect(args.onValueChange).toHaveBeenLastCalledWith(["map"]);
	},
};
