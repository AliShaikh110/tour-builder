"use client";

import { Globe2, Rotate3d } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const SERVICES = [
  { href: "/", label: "Virtual tours", icon: Globe2, active: (path: string) => path === "/" },
  { href: "/spins", label: "Product spins", icon: Rotate3d, active: (path: string) => path.startsWith("/spins") },
];

/** Switches between the platform's services: virtual tours and 360° product spins. */
export function ServiceNav({ className }: { className?: string }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Services" className={cn("flex items-center gap-1 rounded-lg bg-muted/60 p-0.5", className)}>
      {SERVICES.map(({ href, label, icon: Icon, active }) => {
        const current = active(pathname);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? "page" : undefined}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:text-[0.8rem]",
              current && "bg-background text-foreground shadow-sm ring-1 ring-foreground/10",
            )}
          >
            <Icon className="size-3.5" aria-hidden="true" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
