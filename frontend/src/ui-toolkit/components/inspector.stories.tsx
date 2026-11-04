import type { Meta, StoryObj } from "@storybook/react-vite";
import { GeneratorGlyph, XIcon } from "@transitionzero/ui/icons";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { Badge } from "./badge";
import { IconButton } from "./icon-button";
import {
	Inspector,
	InspectorBody,
	InspectorHeader,
	InspectorSection,
	InspectorTitle,
} from "./inspector";

function NorthWind({ onClose }: { onClose: () => void }) {
	return (
		<Inspector aria-label="North wind · Generator" className="h-[640px]">
			<InspectorHeader>
				<InspectorTitle>
					<GeneratorGlyph className="text-warning" />
					North wind
					<Badge>Generator</Badge>
				</InspectorTitle>
				<IconButton size="sm" aria-label="Close" onClick={onClose}>
					<XIcon />
				</IconButton>
			</InspectorHeader>
			<InspectorBody>
				<InspectorSection title="Basics">
					<p className="text-sm">Bus, carrier and control.</p>
				</InspectorSection>
				<InspectorSection title="Capacity">
					<p className="text-sm">p_nom and its limits.</p>
				</InspectorSection>
			</InspectorBody>
		</Inspector>
	);
}

const meta = {
	component: NorthWind,
	tags: ["draft"],
	args: { onClose: fn() },
	decorators: (Story) => (
		<div className="bg-background p-6">
			<Story />
		</div>
	),
} satisfies Meta<typeof NorthWind>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		const inspector = canvas.getByRole("complementary", {
			name: "North wind · Generator",
		});
		const header = inspector.querySelector(
			"[data-slot=inspector-header]",
		) as HTMLElement;
		const title = canvas.getByRole("heading", { name: /North wind/ });
		const section = canvas.getByRole("button", { name: "Basics" });

		await expect(inspector.offsetWidth).toBe(360);
		await expect(getComputedStyle(inspector).borderRadius).toBe("14px");
		await expect(header.offsetHeight).toBe(48);
		await expect(getComputedStyle(header).borderBottomWidth).toBe("1px");
		await expect(getComputedStyle(title).fontSize).toBe("16px");
		await expect(getComputedStyle(title).fontWeight).toBe("600");
		await expect(section.offsetHeight).toBe(44);
		await expect(getComputedStyle(section).fontWeight).toBe("500");
	},
};

export const Keyboard: Story = {
	play: async ({ args, canvas }) => {
		const basics = canvas.getByRole("button", { name: "Basics" });

		await userEvent.tab();
		await expect(canvas.getByRole("button", { name: "Close" })).toHaveFocus();
		await userEvent.tab();
		await expect(basics).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(basics).toHaveAttribute("aria-expanded", "false");
		await waitFor(() =>
			expect(canvas.queryByText("Bus, carrier and control.")).toBeNull(),
		);

		await userEvent.tab({ shift: true });
		await userEvent.keyboard("{Enter}");
		await expect(args.onClose).toHaveBeenCalled();
	},
};
