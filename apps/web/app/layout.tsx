import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Ailex — AI Learning Experience",
  description: "Synchronized, interactive teaching.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
