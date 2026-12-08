import { useLingui } from "@lingui/react/macro";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDownIcon, CopyIcon, FileUpIcon, PlusIcon } from "@/ui/icons";

export function NewNetworkButton({
	project,
	canCopy = true,
	size = "default",
}: {
	project?: string;
	canCopy?: boolean;
	size?: "default" | "lg";
}) {
	const { t } = useLingui();
	const open = useNewNetwork((state) => state.open);
	return (
		<span className="inline-flex shrink-0 items-stretch">
			<Button
				size={size}
				onClick={() =>
					open(
						!canCopy && useNewNetwork.getState().tab === "copy"
							? "blank"
							: undefined,
						project,
					)
				}
				className="rounded-e-none bg-clip-border"
			>
				<PlusIcon />
				{t`New network`}
			</Button>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							size={size === "lg" ? "icon-lg" : "icon"}
							aria-label={t`More ways to create a network`}
							className="w-8 rounded-s-none border-s-primary-foreground/25 bg-clip-border"
						/>
					}
				>
					<ChevronDownIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-75">
					<DropdownMenuItem onClick={() => open("blank", project)}>
						<PlusIcon />
						<span className="flex-1">{t`Blank network`}</span>
						<span
							aria-hidden
							className="text-xs text-foreground-secondary"
						>{t`Blank tab`}</span>
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => open("import", project)}>
						<FileUpIcon />
						<span className="flex-1">{t`Import a file…`}</span>
						<span
							aria-hidden
							className="text-xs text-foreground-secondary"
						>{t`Import tab`}</span>
					</DropdownMenuItem>
					{canCopy && (
						<DropdownMenuItem onClick={() => open("copy", project)}>
							<CopyIcon />
							<span className="flex-1">{t`Copy a network…`}</span>
							<span
								aria-hidden
								className="text-xs text-foreground-secondary"
							>{t`Copy tab`}</span>
						</DropdownMenuItem>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}
