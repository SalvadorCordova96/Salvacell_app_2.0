'use client';

import { Tabs } from '@heroui/react';
import { FileText, MessageCircle, Palette, ShieldCheck, Wrench } from 'lucide-react';
import { InterfacePreferences, SettingsForm } from '@/modules/settings/settings';
import { AdvancedSettings } from '@/modules/settings/settings-advanced';
import { WarrantySettings } from '@/modules/settings/warranty-settings';
import { RecoverySnapshots } from '@/modules/settings/recovery-snapshots';
import { UserAccess } from '@/modules/settings/user-access';
import type { BootData } from '@/lib/types';
import type { Mutation, Theme } from '@/lib/ui';
import type { UiPrefs } from '@/lib/prefs';
import { CustomerMessagingSettings } from '@/modules/customer-messaging/settings';
import type { TeachRuleContext } from '@/modules/customer-messaging/inbox/types';

type Props = {
  data: BootData;
  mutate: (payload: Mutation) => Promise<{ id: number }>;
  notify: (message: string) => void;
  theme: Theme;
  setTheme: (value: Theme) => void;
  prefs: UiPrefs;
  setPrefs: (value: UiPrefs) => void;
  actorId: number;
  actorPermissions: string[];
  canManageSettings: boolean;
  canManageUsers: boolean;
  canManageBackups: boolean;
  canAdminManage: boolean;
  canManageMessaging: boolean;
  messagingTeachContext: TeachRuleContext | null;
  clearMessagingTeachContext: () => void;
  initialTab?: 'general' | 'warranty' | 'security' | 'messaging';
};

const tabs = [
  { id: 'general', label: 'Taller e interfaz', description: 'Datos, tickets, preferencias', icon: Wrench },
  { id: 'warranty', label: 'Garantías', description: 'Reglas y seguimiento', icon: FileText },
  { id: 'security', label: 'Datos y seguridad', description: 'Acceso, respaldo, recuperación', icon: ShieldCheck },
  { id: 'messaging', label: 'Atención por WhatsApp', description: 'Bandeja, agente y vinculación', icon: MessageCircle },
];

export function SettingsWorkspace({ data, mutate, notify, theme, setTheme, prefs, setPrefs, actorId, actorPermissions, canManageSettings, canManageUsers, canManageBackups, canAdminManage, canManageMessaging, messagingTeachContext, clearMessagingTeachContext, initialTab: requestedInitialTab }: Props) {
  const availableTabs = tabs.filter(tab => tab.id === 'security' ? canManageSettings || canManageUsers || canManageBackups : tab.id === 'messaging' ? canManageMessaging : canManageSettings);
  const initialTab = requestedInitialTab && availableTabs.some(tab => tab.id === requestedInitialTab)
    ? requestedInitialTab
    : canManageSettings ? 'general' : canManageMessaging ? 'messaging' : 'security';
  return <div className="settings-workspace">
    <Tabs key={initialTab} className="settings-tabs" defaultSelectedKey={initialTab}>
      <Tabs.ListContainer className="settings-tabs-container">
        <Tabs.List aria-label="Áreas de configuración" className="settings-tabs-list">
          {availableTabs.map(({ id, label, description, icon: Icon }) => <Tabs.Tab key={id} id={id} aria-label={label} className="settings-tab">
            <Icon size={16} aria-hidden="true" /><span className="settings-tab-copy"><strong>{label}</strong><small>{description}</small></span><Tabs.Indicator />
          </Tabs.Tab>)}
        </Tabs.List>
      </Tabs.ListContainer>
      {canManageSettings && <Tabs.Panel id="general" className="settings-tab-panel">
        <SettingsForm settings={data.settings} mutate={mutate} notify={notify} theme={theme} setTheme={setTheme} />
        <InterfacePreferences prefs={prefs} setPrefs={setPrefs} />
      </Tabs.Panel>}
      {canManageSettings && <Tabs.Panel id="warranty" className="settings-tab-panel">
        <WarrantySettings key={`warranty-${data.settings.revision}`} settings={data.settings} mutate={mutate} notify={notify} />
      </Tabs.Panel>}
      <Tabs.Panel id="security" className="settings-tab-panel">
        {canManageBackups && (
          <section className="panel settings-panel" aria-labelledby="manual-backup-heading">
            <div className="section-heading">
              <div><h2 id="manual-backup-heading">Respaldo manual</h2><p>Descarga una copia de los datos de SalvaCell en formato JSON. Guárdala en un lugar privado.</p></div>
            </div>
            <div className="settings-content">
              <a className="sc-button primary" href="/api/taller?export=json" download>Generar respaldo</a>
            </div>
          </section>
        )}
        {canManageSettings && <AdvancedSettings settings={data.settings} mutate={mutate} notify={notify} />}
        {canManageUsers && <UserAccess actorId={actorId} actorPermissions={actorPermissions} canAdminManage={canAdminManage} notify={notify} />}
        {canManageBackups && <RecoverySnapshots />}
      </Tabs.Panel>
      {canManageMessaging && <Tabs.Panel id="messaging" className="settings-tab-panel">
        <CustomerMessagingSettings teachContext={messagingTeachContext} onClearTeachContext={clearMessagingTeachContext} />
      </Tabs.Panel>}
    </Tabs>
    <p className="settings-workspace-note"><Palette size={15} aria-hidden="true" /> Los cambios de cada área se guardan con sus propios controles; cambiar de pestaña no guarda nada automáticamente.</p>
  </div>;
}
