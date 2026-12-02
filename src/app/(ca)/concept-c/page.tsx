import type { Metadata, Viewport } from "next";
import { ConceptC } from "@/concepts/c/ConceptC";
import { ConceptSwitcher } from "@/components/ConceptSwitcher";
import { PageTransition } from "@/components/PageTransition";
import { nomesPrevisualitzacio, robotsPrototip } from "@/lib/prototips";

export const metadata: Metadata = { title: "C · Energy Revolution", robots: robotsPrototip };
export const viewport: Viewport = { themeColor: "#f7f8f5" };

export default function Page() {
  nomesPrevisualitzacio();
  return (
    <>
      <PageTransition>
        <div>
          <ConceptC />
        </div>
      </PageTransition>
      <ConceptSwitcher current="C" />
    </>
  );
}
