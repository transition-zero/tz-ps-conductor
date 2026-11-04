import type { Meta, StoryObj } from "@storybook/react-vite";
import {
	BusGlyph,
	ChevronDownIcon,
	GeneratorGlyph,
	LineGlyph,
	LinkGlyph,
	LoadGlyph,
	type LucideIcon,
	StorageUnitGlyph,
	StoreGlyph,
	TransformerGlyph,
} from "@transitionzero/ui/icons";
import { useState } from "react";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "./collapsible";
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuBadge,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	SidebarTrigger,
} from "./sidebar";

const SECTIONS: {
	name: string;
	items: [string, LucideIcon, string, number][];
}[] = [
	{ name: "Nodes", items: [["Buses", BusGlyph, "text-chart-1", 5]] },
	{
		name: "Branches",
		items: [
			["Lines", LineGlyph, "text-foreground-faint", 6],
			["Links", LinkGlyph, "text-chart-5", 1],
			["Transformers", TransformerGlyph, "text-warning", 0],
		],
	},
	{
		name: "Supply and demand",
		items: [
			["Generators", GeneratorGlyph, "text-warning", 6],
			["Loads", LoadGlyph, "text-destructive", 5],
		],
	},
	{
		name: "Storage",
		items: [
			["Storage units", StorageUnitGlyph, "text-chart-3", 2],
			["Stores", StoreGlyph, "text-chart-2", 0],
		],
	},
];

function Rail({
	onChoose,
	defaultOpen = true,
}: {
	onChoose: (name: string) => void;
	defaultOpen?: boolean;
}) {
	const [active, setActive] = useState("Generators");
	return (
		<div className="h-[720px] bg-background pe-4">
			<SidebarProvider defaultOpen={defaultOpen}>
				<Sidebar collapsible="icon">
					<SidebarHeader>
						<SidebarTrigger />
					</SidebarHeader>
					<SidebarContent>
						{SECTIONS.map((section) => (
							<Collapsible
								key={section.name}
								defaultOpen
								render={<SidebarGroup />}
							>
								<SidebarGroupLabel render={<CollapsibleTrigger />}>
									{section.name}
									<ChevronDownIcon className="transition-transform in-data-panel-open:rotate-180" />
								</SidebarGroupLabel>
								<CollapsibleContent>
									<SidebarMenu>
										{section.items.map(([name, Glyph, tone, count]) => (
											<SidebarMenuItem key={name}>
												<SidebarMenuButton
													isActive={name === active}
													aria-current={name === active ? "page" : undefined}
													tooltip={name}
													onClick={() => {
														setActive(name);
														onChoose(name);
													}}
												>
													<Glyph className={tone} />
													<span>{name}</span>
												</SidebarMenuButton>
												<SidebarMenuBadge>{count}</SidebarMenuBadge>
											</SidebarMenuItem>
										))}
									</SidebarMenu>
								</CollapsibleContent>
							</Collapsible>
						))}
					</SidebarContent>
				</Sidebar>
			</SidebarProvider>
		</div>
	);
}

const meta = {
	title: "Components/NavList",
	component: Rail,
	tags: ["draft"],
	args: { onChoose: fn() },
} satisfies Meta<typeof Rail>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		const rail = canvas
			.getByRole("button", { name: "Buses" })
			.closest("[data-slot=sidebar-inner]") as HTMLElement;
		const item = canvas.getByRole("button", { name: "Buses" });
		const label = canvas.getByRole("button", { name: "Nodes" });
		const count = item.parentElement?.querySelector(
			"[data-slot=sidebar-menu-badge]",
		) as HTMLElement;

		await expect(rail.offsetWidth).toBe(248);
		await expect(getComputedStyle(rail).borderTopRightRadius).toBe("14px");
		await expect(item.offsetHeight).toBe(32);
		await expect(item.querySelector("svg")?.getBoundingClientRect().width).toBe(
			12,
		);
		await expect(getComputedStyle(item).fontWeight).toBe("400");
		await expect(getComputedStyle(label).fontSize).toBe("14px");
		await expect(getComputedStyle(label).fontWeight).toBe("500");
		await expect(count).toHaveTextContent("5");
		await expect(getComputedStyle(count).fontSize).toBe("13px");
		await expect(
			canvas.getByRole("button", { name: "Generators" }),
		).toHaveAttribute("aria-current", "page");
	},
};

export const SectionKeyboard: Story = {
	play: async ({ canvas }) => {
		const nodes = canvas.getByRole("button", { name: "Nodes" });

		await userEvent.tab();
		await userEvent.tab();
		await expect(nodes).toHaveFocus();
		await expect(nodes).toHaveAttribute("aria-expanded", "true");

		await userEvent.keyboard("{Enter}");
		await expect(nodes).toHaveAttribute("aria-expanded", "false");
		await waitFor(() =>
			expect(canvas.queryByRole("button", { name: "Buses" })).toBeNull(),
		);

		await userEvent.keyboard("{Enter}");
		await expect(canvas.getByRole("button", { name: "Buses" })).toBeVisible();
	},
};

export const ItemKeyboard: Story = {
	play: async ({ args, canvas }) => {
		await userEvent.tab();
		await userEvent.tab();
		await userEvent.tab();
		const buses = canvas.getByRole("button", { name: "Buses" });
		await expect(buses).toHaveFocus();

		await userEvent.keyboard("{Enter}");
		await expect(args.onChoose).toHaveBeenCalledWith("Buses");
		await expect(buses).toHaveAttribute("aria-current", "page");

		await userEvent.tab();
		await expect(
			canvas.getByRole("button", { name: "Branches" }),
		).toHaveFocus();
		await userEvent.tab();
		await expect(canvas.getByRole("button", { name: "Lines" })).toHaveFocus();
	},
};

export const CollapsedRail: Story = {
	args: { defaultOpen: false },
	play: async ({ canvas }) => {
		const rail = canvas
			.getByRole("button", { name: "Buses" })
			.closest("[data-slot=sidebar-inner]") as HTMLElement;
		const toggle = canvas.getByRole("button", { name: "Toggle sidebar" });

		await expect(rail.offsetWidth).toBe(48);
		await expect(toggle).toHaveAttribute("aria-expanded", "false");

		await userEvent.tab();
		await expect(toggle).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await waitFor(() => expect(rail.offsetWidth).toBe(248));
		await expect(toggle).toHaveAttribute("aria-expanded", "true");

		await userEvent.keyboard("{Control>}b{/Control}");
		await waitFor(() => expect(rail.offsetWidth).toBe(48));
	},
};
