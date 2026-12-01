import { Suspense } from "react";
import { DualPortalFromSearchParams } from "@/components/portal/DualPortalHome";

function PortalLoadingFallback() {
  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[#F4F1EA]">
      <div className="w-full lg:w-1/2 bg-[#0E3A38] min-h-[320px]" />
      <div className="w-full lg:w-1/2 bg-[#F4F1EA] min-h-[320px]" />
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<PortalLoadingFallback />}>
      <DualPortalFromSearchParams />
    </Suspense>
  );
}
