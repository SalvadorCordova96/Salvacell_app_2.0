'use client';

import { type BootData, type RecordData, type Status, folio } from './types';
import { defaultPrefs, loadPrefs } from '@/lib/prefs';
import { normalize } from '@/lib/format';

export type View =
  | 'home'
  | 'summary'
  | 'finance'
  | 'orders'
  | 'customers'
  | 'quotes'
  | 'payments'
  | 'parts'
  | 'pos'
  | 'inventory'
  | 'suppliers'
  | 'admin'
  | 'settings';
export type Mutation = Record<string, unknown>;
export type Theme = 'system' | 'light' | 'dark';
export type RepairPrintItem =
  | { type: 'order'; order: RecordData; audience?: 'customer' }
  | { type: 'payment'; payment: BootData['payments'][number]; order: RecordData };
export type QuotePrintItem = { type: 'quote'; quote: RecordData };
export type PrintItem =
  | RepairPrintItem
  | QuotePrintItem
  | { type: 'responsiva'; order: RecordData }
  | { type: 'sale'; sale: BootData['sales'][number] }
  | { type: 'delivery'; order: RecordData };

export function initialRoute(): {
  view: View;
  filter: Status | 'todas';
  query: string;
  orderSection: 'orders' | 'parts';
} {
  const validViews: View[] = [
    'home',
    'summary',
    'finance',
    'orders',
    'customers',
    'quotes',
    'payments',
    'parts',
    'pos',
    'inventory',
    'suppliers',
    'admin',
    'settings',
  ];
  try {
    const params = new URLSearchParams(window.location.search);
    const rawView = params.get('v');
    const legacyParts = rawView === 'parts';
    const urlView = (rawView === 'data' ? 'admin' : legacyParts ? 'orders' : rawView) as View | null;
    const stored = loadPrefs();
    const storedView = (
      stored.initialView === 'data'
        ? 'admin'
        : stored.initialView === 'parts'
          ? 'orders'
          : stored.initialView
    ) as View;
    const defaultView = (defaultPrefs.initialView === 'data' ? 'admin' : defaultPrefs.initialView) as View;
    const view =
      urlView && validViews.includes(urlView)
        ? urlView
        : validViews.includes(storedView)
          ? storedView
          : defaultView;
    const rawFilter = params.get('f') || stored.orderFilter;
    const filter = ['nueva', 'proceso', 'terminada', 'todas'].includes(rawFilter)
      ? (rawFilter as Status | 'todas')
      : defaultPrefs.orderFilter;
    return {
      view,
      filter,
      query: params.get('q') || '',
      orderSection: legacyParts || params.get('section') === 'parts' ? 'parts' : 'orders',
    };
  } catch {
    return {
      view:
        defaultPrefs.initialView === 'data'
          ? 'admin'
          : defaultPrefs.initialView === 'parts'
            ? 'orders'
            : (defaultPrefs.initialView as View),
      filter: defaultPrefs.orderFilter,
      query: '',
      orderSection: 'orders',
    };
  }
}

export const matches = (r: RecordData, q: string, quote = false) =>
  normalize(
    [
      folio(r.id, quote),
      r.legacyOrderNumber || '',
      r.firstName,
      r.lastName,
      r.phone,
      r.brand,
      r.model,
      r.problem,
      r.repairType,
    ].join(' ')
  ).includes(normalize(q)) ||
  (!!q.replace(/\D/g, '') && r.phone.replace(/\D/g, '').includes(q.replace(/\D/g, '')));

export { LockScreen } from '@/components/layout/lock-screen';
export {
  Modal,
  Badge,
  Field,
  Method,
  Empty,
  LoadingSkeleton,
} from '@/components/layout/primitives';
export { WorkshopLayout, type NavItem } from '@/components/layout/workshop-layout';
