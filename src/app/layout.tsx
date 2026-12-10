import type { Metadata } from "next";
// import { Inter } from "next/font/google"; // Temporarily removed to fix build
import "./globals.css";

// const inter = Inter({ subsets: ["latin"] }); // Temporarily removed

export const metadata: Metadata = {
  title: "TradeVault",
  description: "AI-powered trading signals",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">
        {children}
      </body>
    </html>
  );
}