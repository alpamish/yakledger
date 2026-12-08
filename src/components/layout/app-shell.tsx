'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';

import { SidebarProvider, SidebarInset } from '@/components/ui/sidebar';
import { SidebarNav, type NavSection } from './sidebar-nav';
import { SectionActiveProvider } from './section-active';
import { Header } from './header';
import { Footer } from './footer';

// QuickSearch is only needed when the user opens the search dialog (⌘K), so
// load its chunk lazily to keep the initial shell bundle smaller.
const AiChatWidget = dynamic(
  () => import('@/components/ai/ai-chat-widget').then((m) => m.AiChatWidget),
  { ssr: false }
);

const QuickSearch = dynamic(
  () => import('@/components/common/quick-search').then((m) => m.QuickSearch),
  { ssr: false }
);

interface AppShellProps {
  children: React.ReactNode | ((section: NavSection) => React.ReactNode);
  activeSection?: NavSection;
  onSectionChange?: (section: NavSection) => void;
  userName?: string;
  userEmail?: string;
  onLogout?: () => void;
}

export function AppShell({
  children,
  activeSection = 'dashboard',
  onSectionChange,
  userName = 'Demo User',
  userEmail = 'demo@yakhshiledger.com',
  onLogout,
}: AppShellProps) {
  const [currentSection, setCurrentSection] = React.useState<NavSection>(activeSection);
  // Keep-alive: once a section is visited it stays mounted (hidden with the
  // `hidden` attribute) so filters, scroll position and selection survive tab
  // switches without re-fetching.
  const [visitedSections, setVisitedSections] = React.useState<NavSection[]>([activeSection]);
  const [searchOpen, setSearchOpen] = React.useState(false);

  const handleSectionChange = React.useCallback(
    (section: NavSection) => {
      setVisitedSections((prev) => (prev.includes(section) ? prev : [...prev, section]));
      setCurrentSection(section);
      onSectionChange?.(section);
    },
    [onSectionChange]
  );

  return (
    <SidebarProvider defaultOpen>
      {/* Sidebar Navigation */}
      <SidebarNav
        activeSection={currentSection}
        onSectionChange={handleSectionChange}
        userName={userName}
        userEmail={userEmail}
      />

      {/* Main Content Area */}
      <SidebarInset className="flex min-h-screen flex-col">
        {/* Header */}
        <Header
          activeSection={currentSection}
          userName={userName}
          userEmail={userEmail}
          onLogout={onLogout}
          onSearchOpen={() => setSearchOpen(true)}
        />

        {/* Main Content — every visited section stays mounted; inactive ones
            are hidden so returning to a tab restores its previous state. */}
        <main className="flex-1 overflow-auto p-4 md:p-6">
          {typeof children === 'function'
            ? visitedSections.map((section) => (
                <div
                  key={section}
                  hidden={section !== currentSection}
                >
                  <SectionActiveProvider active={section === currentSection}>
                    {children(section)}
                  </SectionActiveProvider>
                </div>
              ))
            : children}
        </main>

        {/* Footer */}
        <Footer />
      </SidebarInset>

      {/* Quick Search Dialog */}
      <AiChatWidget />

      <QuickSearch
        open={searchOpen}
        onOpenChange={setSearchOpen}
        onSectionChange={handleSectionChange}
      />
    </SidebarProvider>
  );
}
