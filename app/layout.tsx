import type { Metadata, Viewport } from "next";
import "./globals.css";
import ErrorReporter from "@/components/ErrorReporter";
import IconHelp from "@/components/IconHelp";
import { studioThemeCss } from "@/lib/studio-themes";
import { DEFAULT_STUDIO_THEME, STUDIO_THEME_SCRIPT } from "@/lib/studio-theme-options";

// The studio themes (lib/studio-themes.ts) as CSS variables; built once.
const THEME_CSS = studioThemeCss();

export const metadata: Metadata = {
  title: "Build_Core",
  description: "Multi-Agent Architecture with Live Interactive Preview",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // data-studio-theme: the default theme; the script below switches to the one this browser chose before the page paints
    <html lang="en" className="h-full antialiased" data-studio-theme={DEFAULT_STUDIO_THEME} suppressHydrationWarning>
      <head>
        <style>{THEME_CSS}</style>
        <script dangerouslySetInnerHTML={{ __html: STUDIO_THEME_SCRIPT }} />
        {/* With JavaScript off the app cannot run, so show nothing instead of raw markup. */}
        <noscript>
          <style>{`body{display:none!important}`}</style>
        </noscript>
      </head>
      <body className="min-h-full flex flex-col bg-canvas text-white font-sans">
        <ErrorReporter />
        <IconHelp />
        {children}
      </body>
    </html>
  );
}