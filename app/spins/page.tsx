import type { Metadata } from "next";
import { RequireAuth } from "@/components/auth/require-auth";
import { BrowserOnly } from "@/components/browser-only";
import { DashboardSkeleton } from "@/components/dashboard/dashboard-skeleton";
import { SpinsDashboard } from "@/components/spins/spins-dashboard";

export const metadata: Metadata = { title: "Product spins" };

export default function SpinsPage() {
  return (
    <BrowserOnly fallback={<DashboardSkeleton />}>
      <RequireAuth>
        <SpinsDashboard />
      </RequireAuth>
    </BrowserOnly>
  );
}
