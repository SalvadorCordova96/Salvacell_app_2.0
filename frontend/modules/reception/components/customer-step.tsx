'use client';

import { type Key, type RefObject } from 'react';
import { Button, ComboBox, Input, ListBox } from '@heroui/react';
import { newCustomerKey, type ReceptionCustomer, type ReceptionDraft } from '../types';

export function ReceptionCustomerStep({
  customerId,
  selectedCustomer,
  customer,
  customerSearch,
  customerMatches,
  exactCustomerMatch,
  customerSearchInput,
  onChangeCustomerSearch,
  onChooseCustomer,
  onResetCustomer,
  onOpenChange,
}: {
  customerId: number | '';
  selectedCustomer?: ReceptionCustomer;
  customer: ReceptionDraft['customer'];
  customerSearch: string;
  customerMatches: ReceptionCustomer[];
  exactCustomerMatch?: ReceptionCustomer;
  customerSearchInput: RefObject<HTMLInputElement | null>;
  onChangeCustomerSearch: (value: string) => void;
  onChooseCustomer: (key: Key | null, searchedName?: string) => void;
  onResetCustomer: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  if (selectedCustomer) {
    return (
      <div className="guided-choice guided-customer-selected">
        <div className="notice guided-customer-card">
          <div>
            <strong>
              {selectedCustomer.firstName} {selectedCustomer.lastName}
            </strong>
            <dl className="guided-customer-phones">
              <div>
                <dt>Teléfono de contacto:</dt>
                <dd>{selectedCustomer.phoneAdditional || 'Sin registrar'}</dd>
              </div>
              <div>
                <dt>Teléfono personal:</dt>
                <dd>{selectedCustomer.phone || 'Sin registrar'}</dd>
              </div>
            </dl>
          </div>
        </div>
        <div className="guided-customer-selected-actions">
          <Button type="button" variant="secondary" onPress={onResetCustomer}>
            Cambiar cliente
          </Button>
          <Button
            type="button"
            variant="secondary"
            onPress={() => onChooseCustomer(newCustomerKey, selectedCustomer.firstName)}
          >
            Crear perfil nuevo
          </Button>
        </div>
      </div>
    );
  }

  if (customer.firstName) {
    return (
      <div className="guided-choice guided-customer-selected">
        <div className="notice guided-customer-card">
          <div>
            <strong>
              {customer.firstName} {customer.lastName}
            </strong>
            <span>
              Perfil nuevo · Nombre conservado: <b>{customer.firstName}</b>
            </span>
          </div>
        </div>
        <Button type="button" variant="secondary" onPress={onResetCustomer}>
          Cambiar nombre o buscar otro perfil
        </Button>
      </div>
    );
  }

  return (
    <>
      <label className="field guided-field">
        <span id="reception-customer-name-label">Nombre del cliente</span>
        <ComboBox
          className="reception-customer-combobox"
          fullWidth
          aria-labelledby="reception-customer-name-label"
          allowsEmptyCollection
          defaultFilter={() => true}
          selectedKey={customerId ? String(customerId) : null}
          inputValue={customerSearch}
          onInputChange={onChangeCustomerSearch}
          onSelectionChange={(key) => onChooseCustomer(key)}
          onOpenChange={onOpenChange}
          menuTrigger="manual"
        >
          <ComboBox.InputGroup>
            <Input
              ref={customerSearchInput}
              autoFocus
              aria-label="Buscar cliente por nombre o teléfono"
              placeholder="Escribe el nombre del cliente"
              onChange={(event) => onChangeCustomerSearch(event.target.value)}
            />
            <ComboBox.Trigger />
          </ComboBox.InputGroup>
          <ComboBox.Popover>
            <ListBox>
              {customerMatches.map((item) => {
                const name = `${item.firstName} ${item.lastName}`.trim();
                const contactPhone = item.phoneAdditional
                  ? `Contacto: ${item.phoneAdditional}`
                  : 'Contacto: Sin registrar';
                const personalPhone = item.phone
                  ? `Personal: ${item.phone}`
                  : 'Personal: Sin registrar';
                return (
                  <ListBox.Item key={item.id} id={String(item.id)} textValue={name}>
                    {name}
                    <small>
                      {contactPhone} · {personalPhone}
                    </small>
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                );
              })}
              <ListBox.Item id={newCustomerKey} textValue="Crear perfil nuevo">
                <strong>Crear perfil nuevo</strong>
                <small>Conservar el nombre escrito y registrar un cliente nuevo</small>
                <ListBox.ItemIndicator />
              </ListBox.Item>
            </ListBox>
          </ComboBox.Popover>
        </ComboBox>
      </label>

      {customerSearch.trim().length > 0 && customerMatches.length > 0 && (
        <div className="guided-customer-matches" role="region" aria-label="Perfiles coincidentes">
          <small className="guided-customer-matches-title">Perfiles coincidentes:</small>
          <div className="guided-customer-matches-list">
            {customerMatches.slice(0, 5).map((item) => (
              <button
                key={item.id}
                type="button"
                className="guided-customer-match-btn"
                onClick={() => onChooseCustomer(String(item.id))}
              >
                <strong>
                  {item.firstName} {item.lastName}
                </strong>
                <span>
                  Teléfono de contacto: {item.phoneAdditional || 'Sin registrar'} · Teléfono
                  personal: {item.phone || 'Sin registrar'}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="guided-customer-action">
        <div className="guided-customer-action-buttons">
          <Button
            type="button"
            variant="secondary"
            isDisabled={!customerSearch.trim()}
            onPress={() =>
              onChooseCustomer(
                newCustomerKey,
                customerSearchInput.current?.value || customerSearch
              )
            }
          >
            Crear perfil nuevo
          </Button>
          {exactCustomerMatch && (
            <Button
              type="button"
              variant="secondary"
              onPress={() => onChooseCustomer(String(exactCustomerMatch.id))}
            >
              Usar perfil existente ({exactCustomerMatch.firstName} {exactCustomerMatch.lastName})
            </Button>
          )}
        </div>
        <small>
          {!customerSearch.trim()
            ? 'Escribe el nombre del cliente para filtrar perfiles existentes o crear uno nuevo.'
            : customerMatches.length
              ? 'Puedes elegir un perfil coincidente o usar Crear perfil nuevo conservando el nombre escrito.'
              : 'No hay perfiles coincidentes. Usa Crear perfil nuevo para continuar con el nombre escrito.'}
        </small>
      </div>
    </>
  );
}
