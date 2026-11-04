import type { Meta, StoryObj } from "@storybook/react-vite";
import { FolderOpenIcon, LibraryIcon } from "@transitionzero/ui/icons";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import { CommandGroup, CommandItem, CommandSeparator } from "./command";
import {
	CrumbPicker,
	CrumbPickerContent,
	CrumbPickerTrigger,
} from "./crumb-picker";

const PROJECTS = ["Aurelia demo", "Germany grid", "GB zonal", "Sandbox"];

function ProjectPicker({ onChoose }: { onChoose: (value: string) => void }) {
	const [open, setOpen] = useState(false);
	const choose = (value: string) => {
		onChoose(value);
		setOpen(false);
	};
	return (
		<CrumbPicker open={open} onOpenChange={setOpen}>
			<CrumbPickerTrigger aria-label="Project Aurelia demo, switch project">
				Aurelia demo
			</CrumbPickerTrigger>
			<CrumbPickerContent placeholder="Search projects" empty="No projects.">
				<CommandGroup heading="Projects">
					{PROJECTS.map((project) => (
						<CommandItem
							key={project}
							data-checked={project === "Aurelia demo"}
							onSelect={() => choose(project)}
						>
							{project}
						</CommandItem>
					))}
				</CommandGroup>
				<CommandSeparator />
				<CommandGroup>
					<CommandItem onSelect={() => choose("Open Aurelia demo")}>
						<FolderOpenIcon />
						Open Aurelia demo
					</CommandItem>
					<CommandItem onSelect={() => choose("All projects")}>
						<LibraryIcon />
						All projects
					</CommandItem>
				</CommandGroup>
			</CrumbPickerContent>
		</CrumbPicker>
	);
}

const meta = {
	component: ProjectPicker,
	tags: ["draft"],
	args: { onChoose: fn() },
	decorators: (Story) => (
		<div className="h-[480px] p-6">
			<Story />
		</div>
	),
} satisfies Meta<typeof ProjectPicker>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		const trigger = canvas.getByRole("button", {
			name: "Project Aurelia demo, switch project",
		});

		await expect(trigger.offsetHeight).toBe(32);
		await expect(getComputedStyle(trigger).fontSize).toBe("16px");
		await expect(trigger.querySelector("svg")).not.toBeNull();
	},
};

export const Open: Story = {
	play: async ({ canvas }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: /switch project/ }),
		);
		const popup = (await screen.findByRole("dialog")) as HTMLElement;
		const current = screen.getByRole("option", {
			name: "Aurelia demo current",
		});
		const input = screen.getByRole("combobox");

		await expect(popup.offsetWidth).toBe(320);
		await expect(
			(input.closest("[data-slot=command-input-box]") as HTMLElement)
				.offsetHeight,
		).toBe(40);
		await expect(getComputedStyle(input).fontSize).toBe("14px");
		await expect(getComputedStyle(popup).borderRadius).toBe("16px");
		await expect(current.offsetHeight).toBe(40);
		await expect(getComputedStyle(current).fontWeight).toBe("500");
		await waitFor(() => expect(current.querySelector("svg")).toBeVisible());
		await expect(
			screen.getByRole("option", { name: "Germany grid" }).querySelector("svg"),
		).not.toBeVisible();
	},
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const trigger = canvas.getByRole("button", { name: /switch project/ });

		await userEvent.tab();
		await userEvent.keyboard("{Enter}");
		const input = await screen.findByRole("combobox");
		await waitFor(() => expect(input).toHaveFocus());

		await userEvent.keyboard("gr");
		await waitFor(() =>
			expect(screen.queryByRole("option", { name: "Sandbox" })).toBeNull(),
		);
		await userEvent.keyboard("{Enter}");

		await expect(args.onChoose).toHaveBeenCalledWith("Germany grid");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(trigger).toHaveFocus());
	},
};

export const Escape: Story = {
	play: async ({ args, canvas }) => {
		const trigger = canvas.getByRole("button", { name: /switch project/ });

		await userEvent.click(trigger);
		await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus());
		await userEvent.keyboard("{ArrowDown}{Escape}");

		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(trigger).toHaveFocus());
		await expect(args.onChoose).not.toHaveBeenCalled();
	},
};

export const NoResults: Story = {
	play: async ({ canvas }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: /switch project/ }),
		);
		await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus());
		await userEvent.keyboard("qqq");

		const empty = await screen.findByText("No projects.");
		await waitFor(() => expect(empty).toBeVisible());
		await expect(screen.queryByRole("listbox")).toBeNull();
	},
};

export const SearchIgnoresCurrent: Story = {
	play: async ({ canvas }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: /switch project/ }),
		);
		await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus());
		await userEvent.keyboard("cur");

		await waitFor(() => expect(screen.getByText("No projects.")).toBeVisible());
		await expect(
			screen.queryByRole("option", { name: "Aurelia demo current" }),
		).toBeNull();
	},
};
