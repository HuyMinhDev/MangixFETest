import type { Metadata } from "next";
import TiktokPanel from "../components/tiktok-panel";

export const metadata: Metadata = {
  title: "Test TikTok | Mangix",
};

export default function TiktokPage() {
  return (
    <main className="flex-1">
      <TiktokPanel />
    </main>
  );
}
