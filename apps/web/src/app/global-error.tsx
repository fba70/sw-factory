"use client";

import { useEffect } from "react";
import { ERROR_TITLE, ErrorState } from "@/components/error-state";
import { StandaloneHeading, StandalonePage } from "@/components/standalone-page";
import "./globals.css";

/** Replaces the root layout, so it owns the document and applies the theme next-themes would have. */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    let theme: string | null = null;
    try {
      theme = window.localStorage.getItem("theme");
    } catch {}
    const dark = theme === "dark" || ((theme === null || theme === "system") && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  }, []);
  return (
    <html lang="en" className="font-sans antialiased">
      <body>
        <StandalonePage>
          <StandaloneHeading title={ERROR_TITLE} />
          <ErrorState error={error} retry={retry} />
        </StandalonePage>
      </body>
    </html>
  );
}
