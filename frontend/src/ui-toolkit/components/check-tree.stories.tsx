import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent } from "storybook/test";
import { CheckTree } from "./check-tree";

interface File {
	path: string;
	size: string;
}

const FILES: File[] = [
	{ path: "network.nc", size: "2.1 MB" },
	{ path: "runs/2030.nc", size: "4.0 MB" },
	{ path: "runs/2040.nc", size: "4.2 MB" },
	{ path: "runs/old/2019.nc", size: "3.9 MB" },
];

function Files({
	onChange,
	initial = [],
}: {
	onChange: (selected: string[]) => void;
	initial?: string[];
}) {
	const [selected, setSelected] = useState(new Set(initial));
	return (
		<CheckTree
			className="w-96"
			items={FILES}
			id={(file) => file.path}
			folders={(file) => file.path.split("/").slice(0, -1)}
			label={(file) => file.path}
			selected={selected}
			onSelectedChange={(next) => {
				setSelected(next);
				onChange([...next].sort());
			}}
		>
			{(file) => (
				<span className="flex justify-between gap-2 text-sm">
					{file.path.split("/").at(-1)}
					<span className="text-muted-foreground">{file.size}</span>
				</span>
			)}
		</CheckTree>
	);
}

const meta = {
	component: Files,
	tags: ["draft"],
	args: { onChange: fn() },
} satisfies Meta<typeof Files>;

export default meta;

type Story = StoryObj<typeof meta>;

export const MixedParent: Story = {
	args: { initial: ["runs/2030.nc"] },
	play: async ({ canvas }) => {
		const runs = canvas.getByRole("checkbox", { name: "runs/" });
		const all = canvas.getByRole("checkbox", { name: "Select all" });

		await expect(runs).toHaveAttribute("aria-checked", "mixed");
		await expect(all).toHaveAttribute("aria-checked", "mixed");
		await expect(canvas.getByText("1 of 4 selected")).toBeVisible();
	},
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const all = canvas.getByRole("checkbox", { name: "Select all" });

		await userEvent.tab();
		await expect(all).toHaveFocus();

		await userEvent.keyboard("{ArrowDown}");
		await expect(
			canvas.getByRole("checkbox", { name: "network.nc" }),
		).toHaveFocus();
		await userEvent.keyboard("{ArrowDown}");
		const runs = canvas.getByRole("checkbox", { name: "runs/" });
		await expect(runs).toHaveFocus();

		await userEvent.keyboard(" ");
		await expect(args.onChange).toHaveBeenLastCalledWith([
			"runs/2030.nc",
			"runs/2040.nc",
			"runs/old/2019.nc",
		]);
		await expect(runs).toHaveAttribute("aria-checked", "true");
		await expect(all).toHaveAttribute("aria-checked", "mixed");

		await userEvent.keyboard("{ArrowDown}{ArrowDown}");
		const run2040 = canvas.getByRole("checkbox", { name: "runs/2040.nc" });
		await expect(run2040).toHaveFocus();
		await userEvent.keyboard(" ");
		await expect(runs).toHaveAttribute("aria-checked", "mixed");

		await userEvent.keyboard("{ArrowUp}");
		await expect(
			canvas.getByRole("checkbox", { name: "runs/2030.nc" }),
		).toHaveFocus();
	},
};
