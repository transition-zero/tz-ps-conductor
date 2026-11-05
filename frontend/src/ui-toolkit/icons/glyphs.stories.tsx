import type { Meta, StoryObj } from "@storybook/react-vite";
import {
	AppMark,
	BusGlyph,
	CheckIcon,
	ChevronDownIcon,
	GeneratorGlyph,
	LineGlyph,
	LinkGlyph,
	LoadGlyph,
	MoreHorizontalIcon,
	PlusIcon,
	StorageUnitGlyph,
	StoreGlyph,
	TransformerGlyph,
	XIcon,
} from "@transitionzero/ui/icons";
import { expect, within } from "storybook/test";

const GLYPHS = {
	AppMark,
	BusGlyph,
	LineGlyph,
	LinkGlyph,
	TransformerGlyph,
	GeneratorGlyph,
	LoadGlyph,
	StorageUnitGlyph,
	StoreGlyph,
};

const LUCIDE = {
	ChevronDownIcon,
	CheckIcon,
	XIcon,
	MoreHorizontalIcon,
	PlusIcon,
};

const meta = {
	title: "Icons",
	tags: ["draft"],
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

export const BesideLucide: Story = {
	render: () => (
		<div className="flex flex-col gap-4 text-foreground">
			{[GLYPHS, LUCIDE].map((icons) => (
				<div key={Object.keys(icons)[0]} className="flex items-center gap-4">
					{Object.entries(icons).map(([name, Icon]) => (
						<span
							key={name}
							title={name}
							className="flex items-center gap-1 text-sm"
						>
							<Icon size={16} />
							{name.replace(/(Glyph|Icon)$/, "")}
						</span>
					))}
				</div>
			))}
		</div>
	),
};

export const Color: Story = {
	render: () => <BusGlyph color="rgb(255, 0, 0)" size={16} />,
	play: async ({ canvasElement }) => {
		const path = canvasElement.querySelector("svg path");

		await expect(path).not.toBeNull();
		await expect(getComputedStyle(path as Element).fill).toBe("rgb(255, 0, 0)");
	},
};

export const Mark: Story = {
	render: () => (
		<div className="flex items-center gap-4 text-foreground">
			<AppMark size={32} />
			<AppMark size={32} color="rgb(255, 0, 0)" aria-hidden="true" />
		</div>
	),
	play: async ({ canvasElement }) => {
		const mark = within(canvasElement).getByRole("img", {
			name: "TransitionZero",
		});
		const hidden = canvasElement.querySelector(
			"svg[aria-hidden]",
		) as SVGSVGElement;

		await expect(
			getComputedStyle(mark.querySelector("path") as Element).fill,
		).toBe(getComputedStyle(canvasElement.firstElementChild as Element).color);
		await expect(hidden).not.toHaveAttribute("role");
		await expect(hidden).not.toHaveAttribute("aria-label");
		await expect(
			getComputedStyle(hidden.querySelector("path") as Element).fill,
		).toBe("rgb(255, 0, 0)");
	},
};
