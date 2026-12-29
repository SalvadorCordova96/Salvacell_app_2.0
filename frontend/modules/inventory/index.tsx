'use client';

import type { ComponentProps } from 'react';
import { PosView } from '@/modules/pos';

type AccessoryInventoryProps = Omit<ComponentProps<typeof PosView>, 'catalogOnly'>;

/** Dedicated inventory entry point; it reuses the established catalog editor and stock flows. */
export function AccessoryInventory(props: AccessoryInventoryProps) {
  return <PosView {...props} catalogOnly />;
}
