import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "XRPL Sentinel",
  description: "Read-only cross-market radar, risk gateway and watchdog for the XRPL DEX.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#0b1020", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-[#0b1020] text-slate-200 antialiased">{children}</body>
    </html>
  );
}
