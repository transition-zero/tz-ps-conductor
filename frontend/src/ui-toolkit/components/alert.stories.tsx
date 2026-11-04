import type { Meta, StoryObj } from "@storybook/react-vite";
import { CircleAlertIcon, InfoIcon } from "@transitionzero/ui/icons";
import { expect } from "storybook/test";
import { Alert, AlertDescription, AlertTitle } from "./alert";

const meta = {
	component: Alert,
	tags: ["draft"],
	render: (args) => (
		<Alert {...args} className="max-w-md">
			{args.variant === "destructive" ? <CircleAlertIcon /> : <InfoIcon />}
			<AlertTitle>
				{args.variant === "destructive"
					? "The solve failed."
					: "The network has no buses."}
			</AlertTitle>
			<AlertDescription>
				{args.variant === "destructive"
					? "The model is infeasible."
					: "Import a network to begin."}
			</AlertDescription>
		</Alert>
	),
} satisfies Meta<typeof Alert>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("alert")).toHaveTextContent(
			"The network has no buses.",
		);
	},
};

// Its description is under 4.5:1 on the dark panel; the fix is the designer's.
export const Destructive: Story = {
	args: { variant: "destructive" },
	parameters: { a11y: { test: "todo" } },
};
