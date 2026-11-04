import type { Meta, StoryObj } from "@storybook/react-vite";
import { FolderIcon, NetworkIcon } from "@transitionzero/ui/icons";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import { Button } from "./button";
import {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandFooter,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandMeta,
} from "./command";
import { Kbd } from "./kbd";
import { StatusDot } from "./status-dot";

const NETWORKS = [
	{ name: "Cheap solar", project: "Aurelia demo", tone: "warning" },
	{ name: "High wind + batteries", project: "Aurelia demo", tone: "warning" },
	{ name: "Gas phase-out 2035", project: "Aurelia demo" },
	{ name: "GB zonal · 2019", project: "GB zonal", tone: "destructive" },
] as const;

const PROJECTS = ["Aurelia demo", "Germany grid", "GB zonal", "Sandbox"];

function Search({
	onChoose,
	defaultOpen,
}: {
	onChoose: (value: string) => void;
	defaultOpen?: boolean;
}) {
	const [open, setOpen] = useState(defaultOpen ?? false);
	const choose = (value: string) => {
		onChoose(value);
		setOpen(false);
	};
	return (
		<>
			<Button variant="outline" onClick={() => setOpen(true)}>
				Search
			</Button>
			<CommandDialog open={open} onOpenChange={setOpen}>
				<Command size="md">
					<CommandInput placeholder="Search…">
						<Kbd>Esc</Kbd>
					</CommandInput>
					<CommandEmpty>No results found.</CommandEmpty>
					<CommandList>
						<CommandGroup heading="Networks">
							{NETWORKS.map((network) => (
								<CommandItem
									key={network.name}
									onSelect={() => choose(network.name)}
								>
									<NetworkIcon />
									{network.name}
									{"tone" in network && <StatusDot tone={network.tone} />}
									<CommandMeta>{network.project}</CommandMeta>
								</CommandItem>
							))}
						</CommandGroup>
						<CommandGroup heading="Projects">
							{PROJECTS.map((project) => (
								<CommandItem key={project} onSelect={() => choose(project)}>
									<FolderIcon />
									{project}
								</CommandItem>
							))}
						</CommandGroup>
					</CommandList>
					<CommandFooter>
						<span>
							<Kbd>↑↓</Kbd>navigate
						</span>
						<span>
							<Kbd>↵</Kbd>open
						</span>
						<span>
							<Kbd>esc</Kbd>close
						</span>
					</CommandFooter>
				</Command>
			</CommandDialog>
		</>
	);
}

const meta = {
	component: Search,
	tags: ["draft"],
	args: { onChoose: fn() },
} satisfies Meta<typeof Search>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Open: Story = {
	args: { defaultOpen: true },
	play: async () => {
		const dialog = await screen.findByRole("dialog");
		const input = screen.getByRole("combobox");
		const box = input.closest("[data-slot=command-input-box]") as HTMLElement;
		const first = screen.getByRole("option", { name: /Cheap solar/ });
		const heading = screen.getByText("Networks");
		const footer = dialog.querySelector(
			"[data-slot=command-footer]",
		) as HTMLElement;

		await expect(dialog.offsetWidth).toBe(720);
		await expect(box.offsetHeight).toBe(48);
		await expect(getComputedStyle(input).fontSize).toBe("17px");
		await expect(getComputedStyle(heading).fontWeight).toBe("600");
		await expect(first.offsetHeight).toBe(40);
		await expect(getComputedStyle(first).fontSize).toBe("15px");
		await expect(first).toHaveAttribute("aria-selected", "true");
		await waitFor(() =>
			expect(first.querySelector("[data-slot=command-enter]")).toBeVisible(),
		);
		await expect(
			screen
				.getByRole("option", { name: /Gas phase-out/ })
				.querySelector("[data-slot=command-enter]"),
		).not.toBeVisible();
		await expect(
			first.querySelector("[data-slot=status-dot]")?.nextElementSibling,
		).toHaveTextContent("Aurelia demo");
		await expect(footer.offsetHeight).toBe(44);
		await expect(footer.querySelectorAll("[data-slot=kbd]")).toHaveLength(3);
	},
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const trigger = canvas.getByRole("button", { name: "Search" });

		await userEvent.tab();
		await userEvent.keyboard("{Enter}");
		const input = await screen.findByRole("combobox");
		await waitFor(() => expect(input).toHaveFocus());

		await userEvent.keyboard("wind");
		await waitFor(() =>
			expect(screen.queryByRole("option", { name: /Cheap solar/ })).toBeNull(),
		);
		await expect(
			screen.getByRole("option", { name: /High wind \+ batteries/ }),
		).toHaveAttribute("aria-selected", "true");

		await userEvent.clear(input);
		await userEvent.keyboard("{ArrowDown}{ArrowDown}");
		await expect(
			screen.getByRole("option", { name: /Gas phase-out 2035/ }),
		).toHaveAttribute("aria-selected", "true");
		await userEvent.keyboard("{Enter}");

		await expect(args.onChoose).toHaveBeenCalledWith("Gas phase-out 2035");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(trigger).toHaveFocus());
	},
};

export const NoResults: Story = {
	args: { defaultOpen: true },
	play: async () => {
		await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus());
		await userEvent.keyboard("qqq");

		const empty = await screen.findByText("No results found.");
		await waitFor(() => expect(empty).toBeVisible());
		await expect(screen.queryAllByRole("option")).toHaveLength(0);
		await expect(screen.queryByRole("listbox")).toBeNull();

		await userEvent.clear(screen.getByRole("combobox"));
		await waitFor(() => expect(screen.getByRole("listbox")).toBeVisible());
	},
};

export const Sizes: Story = {
	render: () => (
		<div className="flex flex-col gap-6">
			{(["sm", "md"] as const).map((size) => (
				<Command key={size} size={size} label={`Size ${size}`}>
					<CommandInput placeholder={`Search ${size}`} />
					<CommandList>
						<CommandItem>Cheap solar</CommandItem>
					</CommandList>
				</Command>
			))}
		</div>
	),
	play: async ({ canvas }) => {
		for (const [size, box, font, item] of [
			["sm", 40, "14px", "14px"],
			["md", 48, "17px", "15px"],
		] as const) {
			const input = canvas.getByPlaceholderText(`Search ${size}`);
			const option = input
				.closest("[data-slot=command]")
				?.querySelector("[data-slot=command-item]") as HTMLElement;

			await expect(
				(input.closest("[data-slot=command-input-box]") as HTMLElement)
					.offsetHeight,
			).toBe(box);
			await expect(getComputedStyle(input).fontSize).toBe(font);
			await expect(getComputedStyle(option).fontSize).toBe(item);
		}
	},
};

export const Escape: Story = {
	play: async ({ args, canvas }) => {
		const trigger = canvas.getByRole("button", { name: "Search" });

		await userEvent.click(trigger);
		await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus());
		await userEvent.keyboard("{Escape}");

		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(trigger).toHaveFocus());
		await expect(args.onChoose).not.toHaveBeenCalled();
	},
};
