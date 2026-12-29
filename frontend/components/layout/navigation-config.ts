import {
  ClipboardList,
  Coins,
  Database,
  FileText,
  LayoutDashboard,
  Package,
  Settings as SettingsIcon,
  ShoppingBag,
  Truck,
  UsersRound,
  Wallet,
  SlidersHorizontal,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { type View } from '@/frontend/ui';

export const MODULE_TITLES: Record<View, string> = {
  home: 'Inicio',
  summary: 'Resumen financiero',
  finance: 'Finanzas',
  inventory: 'Inventario de accesorios',
  orders: 'Órdenes de reparación',
  customers: 'Clientes',
  quotes: 'Presupuestos',
  payments: 'Cobros',
  parts: 'Refacciones',
  pos: 'Punto de venta',
  suppliers: 'Proveedores y compras',
  admin: 'Administración',
  settings: 'Configuraciones',
};

export const MODULE_SUBTITLES: Record<View, string> = {
  home: 'Controla la operación diaria desde un solo lugar.',
  summary: 'Consulta ingresos, adeudos y resultados sin ocultar los costos desconocidos.',
  finance: 'Administra saldos, movimientos, abonos y compromisos del negocio.',
  inventory: 'Consulta el catálogo, precios y existencias de accesorios.',
  orders: 'Recibe, repara y da seguimiento a cada equipo.',
  customers: 'Consulta el historial de reparaciones y compras vinculadas a cada cliente.',
  quotes: 'Cotiza una reparación y conviértela en orden.',
  payments: 'Registra pagos y consulta lo que falta por cobrar.',
  parts: 'Pendientes internos, compras y costos de piezas.',
  pos: 'Vende accesorios e imprime cada ticket.',
  suppliers: 'Cotiza, compra y recibe refacciones.',
  admin: 'Gestiona datos del taller y asignaciones administrativas.',
  settings: 'Define las reglas y preferencias del taller.',
};

export const MODULE_NAV = [
  { id: 'home', label: 'Inicio', icon: LayoutDashboard },
  { id: 'summary', label: 'Resumen', icon: LayoutDashboard },
  { id: 'finance', label: 'Finanzas', icon: Coins },
  { id: 'orders', label: 'Órdenes', icon: ClipboardList },
  { id: 'pos', label: 'Punto de venta', icon: ShoppingBag },
  { id: 'inventory', label: 'Inventario', icon: Package },
  { id: 'payments', label: 'Cobros', icon: Wallet },
  { id: 'customers', label: 'Clientes', icon: UsersRound },
  { id: 'quotes', label: 'Presupuestos', icon: FileText },
  { id: 'suppliers', label: 'Proveedores', icon: Truck },
  { id: 'admin', label: 'Administración', icon: Database },
  { id: 'settings', label: 'Configuraciones', icon: SettingsIcon },
] as const;

export const DESKTOP_NAV_GROUPS: {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  views: readonly View[];
}[] = [
  {
    id: 'workshop',
    label: 'Taller',
    description: 'Recepción y reparaciones',
    icon: Wrench,
    views: ['home', 'orders'],
  },
  {
    id: 'relationships',
    label: 'Clientes y proveedores',
    description: 'Historiales y cotizaciones',
    icon: UsersRound,
    views: ['customers', 'quotes', 'suppliers'],
  },
  {
    id: 'control',
    label: 'Cobros y control',
    description: 'Cobros y reportes',
    icon: SlidersHorizontal,
    views: ['payments', 'summary'],
  },
  {
    id: 'management',
    label: 'Gestión del sistema',
    description: 'Administración y configuración',
    icon: Database,
    views: ['admin', 'settings'],
  },
];

export const QUICK_ACCESS_VIEWS = ['pos'] as const satisfies readonly View[];
export const MOBILE_PRIMARY_VIEWS = ['orders', 'pos', 'payments'] as const satisfies readonly View[];
