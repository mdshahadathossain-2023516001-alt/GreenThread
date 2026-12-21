"use client";

import { Reveal } from "@/components/motion/Reveal";

// Page enter for factory screens: each screen settles in when it opens (a short
// fade under reduced motion). No exit animation is faked.
export default function Template({ children }: { children: React.ReactNode }) {
  return <Reveal>{children}</Reveal>;
}
