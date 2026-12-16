import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { type Theme, useTheme } from "@/components/theme-provider";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { ContrastIcon, type LucideIcon, MoonIcon, SunIcon } from "@/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

const ICONS: Record<Theme, LucideIcon> = {
	light: SunIcon,
	dark: MoonIcon,
	system: ContrastIcon,
};

const MOTION =
	"motion-safe:transition-transform motion-safe:duration-450 motion-safe:ease-spring";
const HOVER: Record<Theme, string> = {
	light:
		"motion-safe:group-hover/theme:rotate-45 motion-safe:group-hover/theme:scale-106",
	dark: "motion-safe:group-hover/theme:-rotate-18",
	system: "motion-safe:group-hover/theme:rotate-180",
};

// Each tile sets its own theme class, so it shows that theme whatever the app is in.
function MiniApp({ theme }: { theme: "light" | "dark" }) {
	return (
		<g className={theme}>
			<rect width="72" height="48" className="fill-background" />
			<rect x="0" y="0" width="18" height="48" className="fill-card" />
			<rect x="18" y="0" width="0.6" height="48" className="fill-border" />
			<rect
				x="4"
				y="6"
				width="10"
				height="2.4"
				rx="1.2"
				className="fill-brand"
			/>
			<rect
				x="4"
				y="12"
				width="9"
				height="2"
				rx="1"
				className="fill-border-strong"
			/>
			<rect
				x="4"
				y="17"
				width="7"
				height="2"
				rx="1"
				className="fill-border-strong"
			/>
			<rect
				x="4"
				y="22"
				width="8"
				height="2"
				rx="1"
				className="fill-border-strong"
			/>
			<rect
				x="23"
				y="6"
				width="44"
				height="37"
				rx="3"
				className="fill-card stroke-border"
				strokeWidth="0.6"
			/>
			<rect
				x="27"
				y="11"
				width="16"
				height="2.4"
				rx="1.2"
				className="fill-foreground-faint"
			/>
			<rect
				x="27"
				y="18"
				width="36"
				height="1.8"
				rx="0.9"
				className="fill-border-strong"
			/>
			<rect
				x="27"
				y="23"
				width="30"
				height="1.8"
				rx="0.9"
				className="fill-border-strong"
			/>
			<rect
				x="27"
				y="28"
				width="33"
				height="1.8"
				rx="0.9"
				className="fill-border-strong"
			/>
			<rect
				x="27"
				y="33"
				width="24"
				height="1.8"
				rx="0.9"
				className="fill-border-strong"
			/>
		</g>
	);
}

function ThemePreview({ theme }: { theme: Theme }) {
	const clip = useId();
	return (
		<svg viewBox="0 0 72 48" className="block aspect-3/2 w-full" aria-hidden>
			{theme === "system" ? (
				<>
					<defs>
						<clipPath id={clip}>
							<rect x="36" y="0" width="36" height="48" />
						</clipPath>
					</defs>
					<MiniApp theme="light" />
					<g clipPath={`url(#${clip})`}>
						<MiniApp theme="dark" />
					</g>
				</>
			) : (
				<MiniApp theme={theme} />
			)}
		</svg>
	);
}

function ThemeToggle({ onPick }: { onPick?: (theme: Theme) => void }) {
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
						className="group/theme"
					/>
				}
			>
				<TriggerIcon
					className={cn("size-4", MOTION, HOVER[theme])}
					strokeWidth={1.75}
				/>
			</PopoverTrigger>
			<PopoverContent align="end" sideOffset={6} className="w-80">
				<div className="p-2.5">
					<RadioGroup
						value={theme}
						onValueChange={(next) => {
							setTheme(next as Theme);
							onPick?.(next as Theme);
						}}
						aria-label={t`Theme`}
						className="grid grid-cols-3 gap-3"
					>
						{options.map(([id, label]) => {
							const on = theme === id;
							const Icon = ICONS[id];
							return (
								<Radio.Root
									key={id}
									value={id}
									className="group/theme flex cursor-pointer flex-col items-center gap-2"
								>
									<span
										className={cn(
											"block w-full overflow-hidden rounded-md ring-1 transition-shadow",
											on
												? "ring-2 ring-brand ring-offset-2 ring-offset-popover"
												: "ring-border-strong group-hover/theme:ring-foreground/30",
										)}
									>
										<ThemePreview theme={id} />
									</span>
									<span
										className={cn(
											"flex items-center gap-1.5 text-sm",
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
				</div>
			</PopoverContent>
		</Popover>
	);
}

export { ThemeToggle };
