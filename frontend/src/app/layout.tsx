import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Krikbuzz Live — Real-Time Match Centre",
  description: "Live ball-by-ball cricket scorecard, predictions, fan chat, and match Q&A.",
  manifest: "/manifest.json",
};

export const viewport: Viewport = {
  themeColor: "#0f172a",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-[#f4f6f9] text-[#0f172a] font-sans">
        {children}
      </body>
    </html>
  );
}
