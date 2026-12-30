import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ช่วยจัด — พอร์ตหุ้น US & ปรับสัดส่วน Dime!",
  description: "ช่วยจัดพอร์ตหุ้นอเมริกา Dime! สรุปผลตอบแทน ประเมินมูลค่า และคำนวณคำสั่งปรับพอร์ตอัตโนมัติ",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0D0E0D",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="th" className="dark">
      <body className="min-h-screen bg-[#0D0E0D] text-[#F3F2EE] antialiased selection:bg-[#4CC38A]/20 selection:text-[#F3F2EE]">
        {children}
      </body>
    </html>
  );
}
