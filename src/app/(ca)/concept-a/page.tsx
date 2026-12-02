import type { Metadata, Viewport } from "next";
import { ConceptA } from "@/concepts/a/ConceptA";
import { ConceptSwitcher } from "@/components/ConceptSwitcher";
import { PageTransition } from "@/components/PageTransition";
import { nomesPrevisualitzacio, robotsPrototip } from "@/lib/prototips";

export const metadata: Metadata = { title: "A · Energy Intelligence", robots: robotsPrototip };
export const viewport: Viewport = { themeColor: "#040706" };

export default function Page() {
  nomesPrevisualitzacio();
  return (
    <>
      <PageTransition>
        <div>
          <ConceptA />
        </div>
      </PageTransition>
      <ConceptSwitcher current="A" />
    </>
  );
}
