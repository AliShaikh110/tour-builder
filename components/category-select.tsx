"use client";

import { ChevronDown } from "lucide-react";
import type { ComponentProps } from "react";
import { CATEGORIES } from "@/lib/constants";
import type { TourCategory } from "@/lib/types";
import { cn } from "@/lib/utils";

/** A tour category picker (a native select, so it works with the keyboard and on phones). */
export function CategorySelect({
  value,
  onChange,
  className,
  selectClassName,
  ...props
}: Omit<ComponentProps<"select">, "value" | "onChange"> & {
  value: TourCategory;
  onChange: (category: TourCategory) => void;
  /** Classes for the select itself; `className` goes on its wrapper. */
  selectClassName?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as TourCategory)}
        className={cn(
          "h-9 w-full min-w-0 appearance-none rounded-lg border border-input bg-transparent py-1 pr-8 pl-2.5 text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30",
          selectClassName,
        )}
        {...props}
      >
        {CATEGORIES.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}
