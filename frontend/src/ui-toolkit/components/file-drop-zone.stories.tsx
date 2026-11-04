import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { resolvedColour } from "../lib/resolved-colour";
import { FileDropZone } from "./file-drop-zone";

const meta = {
	component: FileDropZone,
	tags: ["draft"],
	args: {
		accept: ".csv,.json",
		label: "Drop a .csv or .json file",
		description: "One file, up to 5,000 generators",
		onFiles: fn(),
	},
	decorators: [
		(Story) => (
			<div className="w-[720px]">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof FileDropZone>;

export default meta;

type Story = StoryObj<typeof meta>;

const csv = () => new File(["name,p_nom\nnorth,1200\n"], "generators.csv");

// A script-made DataTransfer reads back no files, so the drag carries a plain one.
const drag = (zone: Element, type: string, ...files: File[]) => {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", {
		value: { files, types: ["Files"] },
	});
	zone.dispatchEvent(event);
};

export const Default: Story = {
	play: async ({ canvas, canvasElement }) => {
		const zone = canvasElement.querySelector("[data-slot=file-drop-zone]");
		await expect(zone && getComputedStyle(zone).borderColor).toBe(
			resolvedColour("--border-strong"),
		);
		await expect(
			canvas.getByRole("button", { name: "Choose file" }),
		).toHaveAccessibleDescription(
			"Drop a .csv or .json file One file, up to 5,000 generators",
		);
	},
};

export const Focus: Story = {
	play: async ({ canvas }) => {
		await userEvent.tab();
		await expect(
			canvas.getByRole("button", { name: "Choose file" }),
		).toHaveFocus();
	},
};

export const Disabled: Story = {
	args: { disabled: true },
	play: async ({ canvasElement }) => {
		const zone = canvasElement.querySelector("[data-slot=file-drop-zone]");
		await expect(zone && getComputedStyle(zone).opacity).toBe("0.6");
	},
};

export const ErrorState: Story = {
	name: "Error",
	args: { "aria-invalid": true },
};

export const DragOver: Story = {
	play: async ({ canvasElement }) => {
		const zone = canvasElement.querySelector("[data-slot=file-drop-zone]");
		if (!zone) throw new Error("no zone");

		drag(zone, "dragenter", csv());
		await waitFor(() => expect(zone).toHaveAttribute("data-over"));
	},
};

export const Choose: Story = {
	play: async ({ args, canvasElement }) => {
		const input = canvasElement.querySelector("input[type=file]");
		if (!(input instanceof HTMLInputElement)) throw new Error("no input");
		const file = csv();

		await userEvent.upload(input, file);
		await expect(args.onFiles).toHaveBeenCalledWith([file]);
	},
};

export const Drop: Story = {
	play: async ({ args, canvasElement }) => {
		const zone = canvasElement.querySelector("[data-slot=file-drop-zone]");
		if (!zone) throw new Error("no zone");
		const file = csv();

		drag(zone, "dragenter", csv());
		await waitFor(() => expect(zone).toHaveAttribute("data-over"));
		drag(zone, "drop", file);
		await expect(args.onFiles).toHaveBeenCalledWith([file]);
		await waitFor(() => expect(zone).not.toHaveAttribute("data-over"));
	},
};

export const DisabledDrop: Story = {
	args: { disabled: true },
	play: async ({ args, canvasElement }) => {
		const zone = canvasElement.querySelector("[data-slot=file-drop-zone]");
		if (!zone) throw new Error("no zone");

		drag(zone, "drop", csv());
		await expect(args.onFiles).not.toHaveBeenCalled();
	},
};
