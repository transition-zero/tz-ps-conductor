import type { Meta, StoryObj } from "@storybook/react-vite";
import {
	AppMark,
	ChartColumnIcon,
	EllipsisIcon,
	FolderIcon,
	GaugeIcon,
	HistoryIcon,
	InfoIcon,
	LayoutGridIcon,
	LifeBuoyIcon,
	MapIcon,
	PlayIcon,
	SearchIcon,
	SunIcon,
	TableIcon,
} from "@transitionzero/ui/icons";
import { expect } from "storybook/test";
import {
	AppShell,
	AppShellContent,
	AppShellTabRow,
	AppShellTopBar,
} from "./app-shell";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbList,
	BreadcrumbSeparator,
} from "./breadcrumb";
import { Button } from "./button";
import { CrumbPicker, CrumbPickerTrigger } from "./crumb-picker";
import { IconButton } from "./icon-button";
import { Kbd } from "./kbd";
import { PageBody, PageHeader, PageHeaderTitle } from "./page-header";
import { Separator } from "./separator";
import { StatusDot } from "./status-dot";
import { Tabs, TabsList, TabsTrigger } from "./tabs";

function TopBarEnd() {
	return (
		<div className="flex items-center gap-1.5">
			<IconButton aria-label="Help and feedback">
				<LifeBuoyIcon />
			</IconButton>
			<IconButton aria-label="Theme">
				<SunIcon />
			</IconButton>
			<Button variant="ghost" className="w-50 justify-start">
				<SearchIcon data-icon="inline-start" />
				Search
				<Kbd className="ms-auto">⌘K</Kbd>
			</Button>
		</div>
	);
}

function HomeShell() {
	return (
		<AppShell>
			<AppShellTopBar>
				<a
					href="#home"
					className="flex items-center gap-2 text-sm font-semibold"
				>
					<AppMark className="size-[22px]" aria-hidden="true" />
					Composer
				</a>
				<TopBarEnd />
			</AppShellTopBar>
			<AppShellTabRow>
				<Tabs defaultValue="home">
					<TabsList aria-label="Workspace">
						<TabsTrigger value="home">
							<LayoutGridIcon data-icon="inline-start" />
							Home
						</TabsTrigger>
						<TabsTrigger value="projects">
							<FolderIcon data-icon="inline-start" />
							Projects
						</TabsTrigger>
					</TabsList>
				</Tabs>
			</AppShellTabRow>
			<AppShellContent>
				<PageBody>
					<PageHeader>
						<PageHeaderTitle>Home</PageHeaderTitle>
					</PageHeader>
				</PageBody>
			</AppShellContent>
		</AppShell>
	);
}

function NetworkShell() {
	return (
		<AppShell>
			<AppShellTopBar>
				<div className="flex min-w-0 items-center gap-3">
					<a href="#home" aria-label="Home">
						<AppMark className="size-[22px]" aria-hidden="true" />
					</a>
					<Breadcrumb>
						<BreadcrumbList>
							<BreadcrumbItem>
								<CrumbPicker>
									<CrumbPickerTrigger>Aurelia demo</CrumbPickerTrigger>
								</CrumbPicker>
							</BreadcrumbItem>
							<BreadcrumbSeparator />
							<BreadcrumbItem>
								<CrumbPicker>
									<CrumbPickerTrigger>Aurelia · 5-bus demo</CrumbPickerTrigger>
								</CrumbPicker>
							</BreadcrumbItem>
							<BreadcrumbSeparator />
							<BreadcrumbItem>
								<CrumbPicker>
									<CrumbPickerTrigger className="text-sm">
										V2
									</CrumbPickerTrigger>
								</CrumbPicker>
							</BreadcrumbItem>
						</BreadcrumbList>
					</Breadcrumb>
				</div>
				<TopBarEnd />
			</AppShellTopBar>
			<AppShellTabRow>
				<Tabs defaultValue="components">
					<TabsList aria-label="Network">
						<TabsTrigger value="overview">
							<GaugeIcon data-icon="inline-start" />
							Overview
						</TabsTrigger>
						<TabsTrigger value="map">
							<MapIcon data-icon="inline-start" />
							Map
						</TabsTrigger>
						<TabsTrigger value="components">
							<TableIcon data-icon="inline-start" />
							Components
						</TabsTrigger>
						<TabsTrigger value="visualisation">
							<ChartColumnIcon data-icon="inline-start" />
							Visualisation
						</TabsTrigger>
						<TabsTrigger value="history">
							<HistoryIcon data-icon="inline-start" />
							History
						</TabsTrigger>
					</TabsList>
				</Tabs>
				<div className="flex items-center gap-2">
					<IconButton aria-label="Network details">
						<InfoIcon />
					</IconButton>
					<IconButton aria-label="More network actions">
						<EllipsisIcon />
					</IconButton>
					<Separator orientation="vertical" className="my-2.5" />
					<span className="flex items-center gap-2 px-2.5 text-sm text-foreground-secondary">
						<StatusDot tone="success" />
						Succeeded
					</span>
					<Button size="sm">
						<PlayIcon data-icon="inline-start" />
						Solve
					</Button>
				</div>
			</AppShellTabRow>
			<AppShellContent />
		</AppShell>
	);
}

const meta = {
	component: AppShell,
	tags: ["draft"],
	parameters: { layout: "fullscreen" },
} satisfies Meta<typeof AppShell>;

export default meta;

type Story = StoryObj<typeof meta>;

function slot(canvasElement: HTMLElement, name: string) {
	return canvasElement.querySelector(`[data-slot=${name}]`) as HTMLElement;
}

async function expectShell(canvasElement: HTMLElement) {
	const shell = slot(canvasElement, "app-shell");
	const topBar = slot(canvasElement, "app-shell-top-bar");
	const tabRow = slot(canvasElement, "app-shell-tab-row");
	const content = slot(canvasElement, "app-shell-content");

	await expect(shell.offsetHeight).toBe(window.innerHeight);
	await expect(topBar.offsetHeight).toBe(48);
	const tab = tabRow.querySelector("[role=tab]") as HTMLElement;
	await expect(tabRow.offsetHeight).toBe(46);
	await expect(tab.getBoundingClientRect().height).toBe(40);
	await expect(tab.getBoundingClientRect().bottom).toBe(
		tabRow.getBoundingClientRect().bottom,
	);
	await expect(content.offsetHeight).toBe(window.innerHeight - 94);
	await expect(getComputedStyle(topBar).paddingInlineStart).toBe("12px");
	await expect(getComputedStyle(tabRow).paddingInlineStart).toBe("16px");
	await expect(getComputedStyle(topBar).backgroundColor).not.toBe(
		getComputedStyle(content).backgroundColor,
	);
	await expect(getComputedStyle(content).backgroundColor).toBe(
		getComputedStyle(shell).backgroundColor,
	);
	await expect(content.tagName).toBe("MAIN");
}

export const Home: Story = {
	render: () => <HomeShell />,
	play: async ({ canvas, canvasElement }) => {
		await expectShell(canvasElement);
		const home = canvas.getByRole("link", { name: "Composer" });
		await expect(home).toBeVisible();
		await expect(home.querySelector(".lucide-app-mark")).toBeVisible();
		await expect(
			canvas.queryByRole("navigation", { name: "Breadcrumb" }),
		).toBeNull();
		await expect(canvas.getByRole("tab", { name: "Home" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
	},
};

export const Network: Story = {
	render: () => <NetworkShell />,
	play: async ({ canvas, canvasElement }) => {
		await expectShell(canvasElement);
		const crumbs = canvas.getByRole("navigation", { name: "Breadcrumb" });

		await expect(crumbs).toBeVisible();
		await expect(
			canvas.getAllByRole("button", { name: /Aurelia|V2/ }),
		).toHaveLength(3);
		await expect(
			canvas.getByRole("tab", { name: "Components" }),
		).toHaveAttribute("aria-selected", "true");
		await expect(canvas.getByRole("button", { name: "Solve" })).toBeVisible();
	},
};
