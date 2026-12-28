import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "dime. US Portfolio — Value & Growth Rebalancer",
  description:
    "Value-disciplined US growth stock portfolio tracker, investment thesis research, and Dime! order planner.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="th" className="dark">
      <body className="min-h-screen bg-[#0A0A0B] text-[#F4F4F5] antialiased selection:bg-[#10B981]/20 selection:text-white">
        {children}
      </body>
    </html>
  );
}
