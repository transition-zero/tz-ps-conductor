import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import {
	Stepper,
	StepperDescription,
	StepperItem,
	StepperTitle,
	StepperTrigger,
} from "./stepper";

const meta = {
	component: Stepper,
	tags: ["draft"],
	decorators: [
		(Story) => (
			<div className="w-[750px]">
				<Story />
			</div>
		),
	],
} satisfies Meta<typeof Stepper>;

export default meta;

type Story = StoryObj<typeof meta>;

const onStepClick = fn();

export const Numbered: Story = {
	render: () => (
		<Stepper variant="numbered" aria-label="Import">
			<StepperItem status="complete">
				<StepperTrigger onClick={() => onStepClick("File")}>
					<StepperTitle>File</StepperTitle>
				</StepperTrigger>
			</StepperItem>
			<StepperItem status="current">
				<StepperTrigger onClick={() => onStepClick("Columns")}>
					<StepperTitle>Columns</StepperTitle>
				</StepperTrigger>
			</StepperItem>
			<StepperItem status="upcoming">
				<StepperTrigger disabled>
					<StepperTitle>Review</StepperTitle>
				</StepperTrigger>
			</StepperItem>
		</Stepper>
	),
	play: async ({ canvas, canvasElement }) => {
		onStepClick.mockClear();
		const rules = canvasElement.querySelectorAll(
			"[data-slot=stepper-indicator]",
		);
		const [done, current, upcoming] = [...rules] as [Element, Element, Element];

		await expect(canvas.getByRole("list", { name: "Import" })).toBeVisible();
		await expect(rules).toHaveLength(3);
		await expect(done.getBoundingClientRect().height).toBe(3);
		await expect(getComputedStyle(current).backgroundColor).toBe(
			getComputedStyle(done).backgroundColor,
		);
		await expect(getComputedStyle(upcoming).backgroundColor).not.toBe(
			getComputedStyle(current).backgroundColor,
		);
		await expect(canvas.getByRole("button", { name: "1 File" })).toBeVisible();
		await expect(
			canvas.getByRole("listitem", { current: "step" }),
		).toHaveTextContent("Columns");

		await userEvent.tab();
		await expect(canvas.getByRole("button", { name: "1 File" })).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(onStepClick).toHaveBeenCalledWith("File");

		await userEvent.tab();
		await userEvent.keyboard(" ");
		await expect(onStepClick).toHaveBeenLastCalledWith("Columns");

		await userEvent.tab();
		await expect(
			canvas.getByRole("button", { name: "3 Review" }),
		).not.toHaveFocus();
	},
};

export const Boxed: Story = {
	render: () => (
		<Stepper variant="boxed" aria-label="Run">
			<StepperItem status="complete">
				<StepperTitle>Submitted</StepperTitle>
				<StepperDescription>18:48:32</StepperDescription>
			</StepperItem>
			<StepperItem status="complete">
				<StepperTitle>Started</StepperTitle>
				<StepperDescription>18:48:32</StepperDescription>
			</StepperItem>
			<StepperItem status="current">
				<StepperTitle>Running</StepperTitle>
				<StepperDescription>2m 2s so far</StepperDescription>
			</StepperItem>
			<StepperItem status="upcoming">
				<StepperTitle>Finished</StepperTitle>
			</StepperItem>
		</Stepper>
	),
	play: async ({ canvas, canvasElement }) => {
		const boxes = canvasElement.querySelectorAll("[data-slot=stepper-item]");
		const [submitted, , running, finished] = [...boxes] as [
			Element,
			Element,
			Element,
			Element,
		];

		await expect(boxes).toHaveLength(4);
		await expect(canvas.getAllByRole("img", { name: "Complete" })).toHaveLength(
			2,
		);
		await expect(
			canvas.getByRole("status", { name: "In progress" }),
		).toBeVisible();
		await expect(
			canvas.getByRole("img", { name: "Not started" }),
		).toBeVisible();
		await expect(
			canvas.getByRole("listitem", { current: "step" }),
		).toHaveTextContent("Running");
		await expect(submitted.getBoundingClientRect().width).toBe(
			finished.getBoundingClientRect().width,
		);
		await expect(getComputedStyle(running).borderTopColor).not.toBe(
			getComputedStyle(submitted).borderTopColor,
		);
	},
};

export const BoxedFailed: Story = {
	render: () => (
		<Stepper variant="boxed" aria-label="Run">
			<StepperItem status="complete">
				<StepperTitle>Submitted</StepperTitle>
				<StepperDescription>15:20:00</StepperDescription>
			</StepperItem>
			<StepperItem status="complete">
				<StepperTitle>Started</StepperTitle>
				<StepperDescription>15:20:00</StepperDescription>
			</StepperItem>
			<StepperItem status="failed">
				<StepperTitle>Failed</StepperTitle>
				<StepperDescription>15:20:02 · 2s</StepperDescription>
			</StepperItem>
		</Stepper>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("img", { name: "Failed" })).toBeVisible();
		await expect(
			canvas.queryByRole("listitem", { current: "step" }),
		).toBeNull();
	},
};
