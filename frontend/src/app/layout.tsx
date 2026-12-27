import type { Metadata, Viewport } from "next";
import { ThemeProvider } from "@/components/ThemeProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Krikbuzz Live — Real-Time Cricket Match Centre",
    template: "%s | Krikbuzz Live",
  },
  description:
    "Live ball-by-ball cricket scoreboard, over predictions, AI-moderated fan chat, live reactions, and grounded match Q&A.",
  applicationName: "Krikbuzz Live",
  keywords: ["cricket", "live score", "ball by ball", "predictions", "fan chat", "match AI"],
  manifest: "/manifest.json",
  icons: {
    icon: "/icon.svg",
    shortcut: "/icon.svg",
    apple: "/icon.svg",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Krikbuzz Live",
  },
  openGraph: {
    type: "website",
    title: "Krikbuzz Live — Real-Time Cricket Match Centre",
    description:
      "Live ball-by-ball cricket scores, over-by-over predictions, fan chat, and grounded AI Q&A.",
    siteName: "Krikbuzz Live",
  },
  twitter: {
    card: "summary",
    title: "Krikbuzz Live — Real-Time Cricket Match Centre",
    description:
      "Live ball-by-ball cricket scores, over-by-over predictions, fan chat, and grounded AI Q&A.",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0e14" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <body className="min-h-full flex flex-col bg-[#f4f6f9] text-[#0f172a] font-sans">
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
