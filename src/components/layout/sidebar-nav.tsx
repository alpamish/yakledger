'use client';

import * as React from 'react';
import {
  LayoutDashboard,
  Calculator,
  Receipt,
  BarChart3,
  Users,
  HardHat,
  HandCoins,
  Clock,
  Fuel,
  Truck,
  Settings,
  Package,
  UserCog,
  BadgeCheck,
  Wallet,
  Droplets,
  Boxes,
  FolderTree,
  FolderKanban,
  ClipboardList,
} from 'lucide-react';

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
} from '@/components/ui/sidebar';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { usePermissions } from '@/hooks/use-permissions';
import { useTranslations } from 'next-intl';
import { useLocaleSwitcher } from '@/i18n/locale-provider';
import Image from 'next/image';

export type NavSection = 'dashboard' | 'projects' | 'projectCost' | 'expenses' | 'employees' | 'payroll' | 'wallets' | 'contractors' | 'timesheets' | 'fuelUsage' | 'fuelStock' | 'machinery' | 'reports' | 'cashAdvance' | 'approvals' | 'settings' | 'assets' | 'inventory' | 'equipmentIssues' | 'users' | 'costCenters';

interface NavItem {
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  permission: string;
  group: 'main' | 'finance' | 'people' | 'operations' | 'system';
}

const allNavItems: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, permission: 'dashboard:view', group: 'main' },

  { id: 'projects', label: 'Projects', icon: FolderKanban, permission: 'projects:view', group: 'finance' },
  { id: 'expenses', label: 'Expenses', icon: Receipt, permission: 'expenses:view', group: 'finance' },
  { id: 'cashAdvance', label: 'Cash & Advances', icon: HandCoins, permission: 'cashAdvance:view', group: 'finance' },
  { id: 'wallets', label: 'Wallets', icon: Wallet, permission: 'wallets:view', group: 'finance' },
  { id: 'projectCost', label: 'Project Cost', icon: Calculator, permission: 'projectCost:view', group: 'finance' },
  { id: 'costCenters', label: 'Cost Centers', icon: FolderTree, permission: 'projects:view', group: 'finance' },
  { id: 'reports', label: 'Reports', icon: BarChart3, permission: 'reports:view', group: 'finance' },

  { id: 'employees', label: 'Employees', icon: Users, permission: 'employees:view', group: 'people' },
  { id: 'payroll', label: 'Payroll', icon: Wallet, permission: 'employees:payroll:view', group: 'people' },
  { id: 'contractors', label: 'Contractors', icon: HardHat, permission: 'contractors:view', group: 'people' },
  { id: 'timesheets', label: 'Timesheets', icon: Clock, permission: 'timesheets:view', group: 'people' },

  { id: 'fuelUsage', label: 'Fuel Usage', icon: Fuel, permission: 'fuelUsage:view', group: 'operations' },
  { id: 'fuelStock', label: 'Fuel Stock', icon: Droplets, permission: 'fuelUsage:view', group: 'operations' },
  { id: 'machinery', label: 'Machinery', icon: Truck, permission: 'machinery:view', group: 'operations' },
  { id: 'assets', label: 'Assets', icon: Package, permission: 'assets:view', group: 'operations' },
  { id: 'inventory', label: 'Inventory', icon: Boxes, permission: 'inventory:view', group: 'operations' },
  { id: 'equipmentIssues', label: 'Equipment Issues', icon: ClipboardList, permission: 'inventory:view', group: 'operations' },

  { id: 'approvals', label: 'Approvals', icon: BadgeCheck, permission: 'expenses:approve', group: 'system' },
  { id: 'settings', label: 'Settings', icon: Settings, permission: 'settings:view', group: 'system' },
  { id: 'users', label: 'Users', icon: UserCog, permission: 'users:view', group: 'system' },
];

const navGroups: { key: NavItem['group']; label: string }[] = [
  { key: 'main', label: 'Main' },
  { key: 'finance', label: 'Finance' },
  { key: 'people', label: 'People' },
  { key: 'operations', label: 'Operations' },
  { key: 'system', label: 'System' },
];

interface SidebarNavProps {
  activeSection: NavSection;
  onSectionChange: (section: NavSection) => void;
  userName?: string;
  userEmail?: string;
}

export function SidebarNav({
  activeSection,
  onSectionChange,
  userName = 'Demo User',
  userEmail = 'demo@yakhshiledger.com',
}: SidebarNavProps) {
  const { hasPermission } = usePermissions();
  const tNav = useTranslations('nav');
  // Mirror the whole sidebar to the right for RTL locales (Dari). The shadcn
  // Sidebar supports both sides natively — anchoring, border, rail and the
  // mobile sheet all follow this prop.
  const { rtl } = useLocaleSwitcher();
  const initials = userName
    .split(' ')
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  const navItems = React.useMemo(
    () => allNavItems.filter((item) => hasPermission(item.permission)),
    [hasPermission]
  );

  return (
    <Sidebar collapsible="icon" side={rtl ? 'right' : 'left'} className="border-x-0">
      {/* Header - App Logo */}
      <SidebarHeader className="p-3">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              className="hover:bg-sidebar-accent"
              tooltip="YakhshiLedger"
            >
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-emerald-600 text-white">
                  <Image  
                    src="/icon.png"
                    alt="Yakhshi Ledger"
                    className="h-full w-full object-contain"
                    width={32}
                    height={32}
                  />
                
              </div>
              <div className="grid flex-1 text-start text-sm leading-tight">
                <span className="truncate font-bold text-sidebar-foreground">
                  YakhshiLedger
                </span>
                <span className="truncate text-xs text-sidebar-foreground/60">
                  Track & Manage
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarSeparator />

      {/* Navigation */}
      <SidebarContent>
        {navGroups.map((group) => {
          const items = navItems.filter((item) => item.group === group.key);
          if (items.length === 0) return null;
          return (
            <SidebarGroup key={group.key}>
              <SidebarGroupLabel className="text-sidebar-foreground/50">
                {tNav(`groups.${group.key}`)}
              </SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {items.map((item) => {
                    const itemLabel = tNav(`items.${item.id}`);
                    return (
                      <SidebarMenuItem key={item.id}>
                        <SidebarMenuButton
                          isActive={activeSection === item.id}
                          onClick={() => onSectionChange(item.id)}
                          tooltip={itemLabel}
                          className={
                            activeSection === item.id
                              ? 'bg-emerald-600/20 text-emerald-400 hover:bg-emerald-600/30 hover:text-emerald-400 font-medium'
                              : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground'
                          }
                        >
                          <item.icon
                            className={
                              activeSection === item.id
                                ? 'text-emerald-400'
                                : 'text-sidebar-foreground/50'
                            }
                          />
                          <span>{itemLabel}</span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          );
        })}
      </SidebarContent>

      <SidebarSeparator />

      {/* Footer - User Info */}
      <SidebarFooter className="p-3">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              className="hover:bg-sidebar-accent"
              tooltip={userName}
            >
              <Avatar className="size-8">
                <AvatarFallback className="bg-emerald-600/30 text-emerald-400 text-xs font-semibold">
                  {initials}
                </AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-start text-sm leading-tight">
                <span className="truncate font-medium text-sidebar-foreground">
                  {userName}
                </span>
                <span className="truncate text-xs text-sidebar-foreground/50">
                  {userEmail}
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
