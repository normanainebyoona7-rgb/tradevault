import type { Metadata, Viewport } from "next";
import Script from "next/script";
import { Inter } from "next/font/google";
import { ThemeProvider } from "@/components/providers/theme-provider";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  title: "TradeVault - Forex Trade Journal & Calculator",
  description:
    "Track trades, analyze performance, and calculate position sizes with AI signals.",
  manifest: "/app-manifest.json",
  applicationName: "TradeVault",
  appleWebApp: {
    capable: true,
    title: "TradeVault",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: [
      { url: "/brand-mark.svg", type: "image/svg+xml" },
      { url: "/manifest-icon-192.maskable.png", sizes: "192x192", type: "image/png" },
      { url: "/manifest-icon-512.maskable.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: "/brand-mark.svg",
    apple: [
      { url: "/apple-icon-v3-180.png", sizes: "180x180" },
    ],
  },
};

export const viewport: Viewport = {
  themeColor: "#059669",
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
};

const themeInitScript = `
(function () {
  try {
    var saved = localStorage.getItem("tradevault_theme");
    if (saved === "dark") {
      document.documentElement.classList.add("dark");
    }
  } catch (e) {}
})();
`;

const swRegisterScript = `
(function () {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function (err) {
        console.warn('SW registration failed:', err);
      });
    });
  }
})();
`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning className={inter.variable}>
      <body className="font-sans">
        <Script id="tradevault-theme" strategy="beforeInteractive">
          {themeInitScript}
        </Script>
        <Script id="tradevault-sw" strategy="afterInteractive">
          {swRegisterScript}
        </Script>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
