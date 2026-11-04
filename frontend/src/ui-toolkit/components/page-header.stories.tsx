import type { Meta, StoryObj } from "@storybook/react-vite";
import { FolderPlusIcon, PlusIcon } from "@transitionzero/ui/icons";
import { expect } from "storybook/test";
import { Button } from "./button";
import { Card, CardFooter, CardHeader, CardTitle } from "./card";
import { Link } from "./link";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderDescription,
	PageHeaderHeading,
	PageHeaderTitle,
	PageSection,
	SectionLabel,
} from "./page-header";

const meta = {
	component: PageBody,
	tags: ["draft"],
	decorators: (Story) => (
		<div className="bg-background">
			<Story />
		</div>
	),
} satisfies Meta<typeof PageBody>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Home: Story = {
	render: () => (
		<PageBody>
			<PageHeader>
				<PageHeaderTitle>Home</PageHeaderTitle>
				<PageHeaderActions>
					<Button>
						<PlusIcon data-icon="inline-start" />
						New network
					</Button>
					<Button variant="secondary">
						<FolderPlusIcon data-icon="inline-start" />
						New project
					</Button>
				</PageHeaderActions>
			</PageHeader>
			<PageSection title="Recent runs">
				<Card size="sm">
					<CardHeader>
						<CardTitle>Cheap solar</CardTitle>
					</CardHeader>
				</Card>
			</PageSection>
			<PageSection
				title="Projects"
				actions={<Link href="#projects">View all</Link>}
			>
				<Card>
					<CardHeader>
						<CardTitle>GB zonal</CardTitle>
					</CardHeader>
					<CardFooter>4 networks · Updated just now</CardFooter>
				</Card>
			</PageSection>
		</PageBody>
	),
	play: async ({ canvas }) => {
		const title = canvas.getByRole("heading", { level: 1, name: "Home" });
		const runs = canvas.getByRole("region", { name: "Recent runs" });
		const label = canvas.getByRole("heading", { level: 2, name: "Projects" });
		const body = title.closest("[data-slot=page-body]") as HTMLElement;

		await expect(getComputedStyle(body).maxWidth).toBe("1240px");
		await expect(getComputedStyle(body).paddingTop).toBe("32px");
		await expect(getComputedStyle(title).fontSize).toBe("26px");
		await expect(getComputedStyle(title).fontWeight).toBe("600");
		await expect(getComputedStyle(runs).paddingTop).toBe("40px");
		await expect(getComputedStyle(label).fontSize).toBe("15px");
		await expect(getComputedStyle(label).fontWeight).toBe("600");
		await expect(
			canvas.getByRole("region", { name: "Projects" }),
		).toContainElement(canvas.getByRole("link", { name: "View all" }));
	},
};

export const WithDescription: Story = {
	render: () => (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>Aurelia · 5-bus demo</PageHeaderTitle>
					<PageHeaderDescription>
						Stylised country: windy north, offshore hub on the coast, solar
						south, capital load centre, industrial east, north–south HVDC.
					</PageHeaderDescription>
				</PageHeaderHeading>
				<PageHeaderActions>
					<Button variant="secondary">Make a copy</Button>
				</PageHeaderActions>
			</PageHeader>
			<SectionLabel>Network</SectionLabel>
		</PageBody>
	),
	play: async ({ canvas }) => {
		const description = canvas.getByText(/Stylised country/);

		await expect(getComputedStyle(description).fontSize).toBe("14px");
		await expect(
			canvas.getByRole("heading", { level: 2, name: "Network" }),
		).toBeVisible();
	},
};
