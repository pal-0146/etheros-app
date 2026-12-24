import { Suspense } from "react";
import { VaultView } from "@/components/VaultView";

export default function VaultPage() {
  return (
    <Suspense fallback={<div className="h-64 animate-pulse rounded-2xl bg-white dark:bg-slate-900" />}>
      <VaultView />
    </Suspense>
  );
}
