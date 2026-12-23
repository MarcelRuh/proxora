import type { Metadata, Viewport } from "next";
import { Providers } from "@/components/providers";
import { normalizeServerOrigin } from "@/lib/desktop-clients";
import { UI_THEME_BOOTSTRAP } from "@/lib/ui-theme";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(normalizeServerOrigin(process.env.APP_URL) ?? "http://localhost:3000"),
  title: "Proxora",
  description: "Zentrale Verwaltung unabhängiger Proxmox-VE-Hosts.",
  appleWebApp: {
    capable: true,
    title: "Proxora",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  viewportFit: "cover",
  themeColor: "#0a0a0f",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="de"
      suppressHydrationWarning
      data-ui="standard"
      className="dark h-full"
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: UI_THEME_BOOTSTRAP }} />
      </head>
      <body className="min-h-full antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
