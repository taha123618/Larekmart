import type React from "react";
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { shadcn } from "@clerk/ui/themes";
import "./globals.css";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import CartDrawer from "@/components/CartDrawer";
import WishlistDrawer from "@/components/WishlistDrawer";
import QuickViewModal from "@/components/QuickViewModal";
import { ToastContainer } from "react-toastify";
import { ClerkProvider } from "@clerk/nextjs";
import CartStoreHydration from "@/components/providers/CartStoreHydration";
import QueryProvider from "@/components/providers/QueryProvider";
import { RuntimeConfigProvider } from "@/components/providers/RuntimeConfigProvider";
import { ThemeProvider } from "@/components/providers/theme-provider";
import ClientWrapper from "@/wrapper/client-wrapper";
import ScrollToTop from "@/components/common/ScrollToTop";
import PwaRegister from "@/components/common/PwaRegister";
import SupportChatWidget from "@/components/support/SupportChatWidget";
import {
  getSiteUrl,
  SITE_DESCRIPTION,
  SITE_KEYWORDS,
  SITE_NAME,
  SITE_OG_IMAGE,
  SITE_TITLE,
} from "@/lib/site-config";

export const dynamic = "force-dynamic";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL(getSiteUrl()),
  title: {
    default: SITE_TITLE,
    template: `%s | ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  keywords: SITE_KEYWORDS,
  applicationName: SITE_NAME,
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    url: "/",
    locale: "en_US",
    images: [
      {
        url: SITE_OG_IMAGE,
        alt: `${SITE_NAME} marketplace storefront`,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [SITE_OG_IMAGE],
  },
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: SITE_NAME,
  },
  icons: {
    icon: "/icon.png",
    shortcut: "/favicon.ico",
    apple: "/logo.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>): React.JSX.Element {
  // Resolve the Clerk publishable key at runtime so the image can be built
  // without build-time secrets and promoted across environments unchanged.
  const publishableKey =
    process.env.CLERK_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

  // `suppressHydrationWarning` is set on <body> to guard against browser extensions
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      appearance={{ theme: shadcn }}
    >
      <html
        lang="en"
        className="scroll-smooth"
        data-scroll-behavior="smooth"
        suppressHydrationWarning
      >
        <body
          className={`${geistSans.variable} ${geistMono.variable} font-sans bg-slate-50 dark:bg-[#090d16] text-slate-900 dark:text-slate-100 antialiased min-h-screen flex flex-col transition-colors duration-200 relative selection:bg-indigo-500/20 selection:text-indigo-400`}
          suppressHydrationWarning
        >
          <QueryProvider>
            <RuntimeConfigProvider>
              <ThemeProvider
                attribute="class"
                defaultTheme="system"
                enableSystem
                disableTransitionOnChange
              >
                <ClientWrapper>
                  <a
                    href="#main-content"
                    className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-indigo-600 focus:text-white focus:text-sm focus:font-semibold"
                  >
                    Skip to main content
                  </a>
                  <PwaRegister />
                  <CartStoreHydration />
                  <CartDrawer />
                  <WishlistDrawer />
                  <QuickViewModal />

                  {/* FULL-WIDTH MARKETPLACE NAVIGATION */}
                  <Navbar />

                  {/* MAIN CONTENT CONTAINER */}
                  <main
                    id="main-content"
                    className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8"
                  >
                    {children}
                  </main>

                  {/* FULL-WIDTH FOOTER */}
                  <Footer />

                  {/* SCROLL TO TOP FLOATING BUTTON & PROGRESS */}
                  <ScrollToTop />

                  {/* AI SUPPORT ASSISTANT FLOATING CHAT */}
                  <SupportChatWidget />

                  <ToastContainer position="bottom-right" theme="dark" />
                </ClientWrapper>
              </ThemeProvider>
            </RuntimeConfigProvider>
          </QueryProvider>
        </body>
      </html>
    </ClerkProvider>
  );
}
