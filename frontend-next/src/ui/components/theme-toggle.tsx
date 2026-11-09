import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useLingui } from "@lingui/react/macro";
import { cn } from "cn";
import { ContrastIcon, type LucideIcon, MoonIcon, SunIcon } from "lucide-react";
import { useId } from "react";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { type Theme, useTheme } from "./theme-provider";

const ICONS: Record<Theme, LucideIcon> = {
	light: SunIcon,
	dark: MoonIcon,
	system: ContrastIcon,
};

// Hovering a `group/theme` turns the sun's rays, rocks the moon back and swings the
// contrast icon's filled half to the other side.
const MOTION =
	"motion-safe:transition-transform motion-safe:duration-450 motion-safe:ease-[cubic-bezier(0.34,1.4,0.64,1)]";
const HOVER: Record<Theme, string> = {
	light:
		"motion-safe:group-hover/theme:rotate-45 motion-safe:group-hover/theme:scale-106",
	dark: "motion-safe:group-hover/theme:-rotate-18",
	system: "motion-safe:group-hover/theme:rotate-180",
};

// Fixed colours: each tile shows its theme whatever the app is in now.
const LOOK = {
	light: {
		bg: "#f6f5f3",
		panel: "#ffffff",
		line: "#e7e5e2",
		bar: "#d6d3cf",
		ink: "#a8a29e",
		accent: "#4353ff",
	},
	dark: {
		bg: "#151515",
		panel: "#1f1f1f",
		line: "#2c2c2c",
		bar: "#3a3a3a",
		ink: "#5c5c5c",
		accent: "#ffb405",
	},
};

function MiniApp({ look }: { look: (typeof LOOK)["light"] }) {
	return (
		<g>
			<rect width="72" height="48" fill={look.bg} />
			<rect x="0" y="0" width="18" height="48" fill={look.panel} />
			<rect x="18" y="0" width="0.6" height="48" fill={look.line} />
			<rect x="4" y="6" width="10" height="2.4" rx="1.2" fill={look.accent} />
			<rect x="4" y="12" width="9" height="2" rx="1" fill={look.bar} />
			<rect x="4" y="17" width="7" height="2" rx="1" fill={look.bar} />
			<rect x="4" y="22" width="8" height="2" rx="1" fill={look.bar} />
			<rect
				x="23"
				y="6"
				width="44"
				height="37"
				rx="3"
				fill={look.panel}
				stroke={look.line}
				strokeWidth="0.6"
			/>
			<rect x="27" y="11" width="16" height="2.4" rx="1.2" fill={look.ink} />
			<rect x="27" y="18" width="36" height="1.8" rx="0.9" fill={look.bar} />
			<rect x="27" y="23" width="30" height="1.8" rx="0.9" fill={look.bar} />
			<rect x="27" y="28" width="33" height="1.8" rx="0.9" fill={look.bar} />
			<rect x="27" y="33" width="24" height="1.8" rx="0.9" fill={look.bar} />
		</g>
	);
}

function ThemePreview({ theme }: { theme: Theme }) {
	const clip = useId();
	return (
		<svg viewBox="0 0 72 48" className="block aspect-[3/2] w-full" aria-hidden>
			{theme === "system" ? (
				<>
					<defs>
						<clipPath id={clip}>
							<rect x="36" y="0" width="36" height="48" />
						</clipPath>
					</defs>
					<MiniApp look={LOOK.light} />
					<g clipPath={`url(#${clip})`}>
						<MiniApp look={LOOK.dark} />
					</g>
				</>
			) : (
				<MiniApp look={LOOK[theme]} />
			)}
		</svg>
	);
}

function ThemeToggle() {
	const { t } = useLingui();
	const { theme, setTheme } = useTheme();
	const TriggerIcon = ICONS[theme];
	const options: [Theme, string][] = [
		["light", t`Light`],
		["dark", t`Dark`],
		["system", t`System`],
	];

	return (
		<Popover>
			<PopoverTrigger
				render={
					<Button
						variant="ghost"
						size="icon"
						aria-label={t`Theme`}
						title={t`Theme`}
						className="group/theme text-foreground-secondary hover:bg-accent hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground"
					/>
				}
			>
				<TriggerIcon
					className={cn("size-[17px]", MOTION, HOVER[theme])}
					strokeWidth={1.75}
				/>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				sideOffset={6}
				className="w-80 gap-0 rounded-[10px] border border-border-strong bg-muted p-2 shadow-float ring-0"
			>
				<RadioGroup
					value={theme}
					onValueChange={(next) => setTheme(next as Theme)}
					aria-label={t`Theme`}
					className="grid grid-cols-3 gap-3 p-1.5"
				>
					{options.map(([id, label]) => {
						const on = theme === id;
						const Icon = ICONS[id];
						return (
							<Radio.Root
								key={id}
								value={id}
								className="group/theme flex flex-col items-center gap-2 rounded-[10px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>
								<span
									className={cn(
										"block w-full overflow-hidden rounded-lg ring-1 transition-shadow",
										on
											? "ring-2 ring-brand ring-offset-2 ring-offset-muted"
											: "ring-border-strong group-hover/theme:ring-foreground/30",
									)}
								>
									<ThemePreview theme={id} />
								</span>
								<span
									className={cn(
										"flex items-center gap-1.5 text-[12.5px]",
										on
											? "font-medium text-foreground"
											: "text-foreground-secondary group-hover/theme:text-foreground",
									)}
								>
									<Icon
										className={cn("size-3", MOTION, HOVER[id])}
										strokeWidth={2}
									/>
									{label}
								</span>
							</Radio.Root>
						);
					})}
				</RadioGroup>
			</PopoverContent>
		</Popover>
	);
}

export { ThemeToggle };
