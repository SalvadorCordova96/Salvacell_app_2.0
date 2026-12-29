import type { getDatabase } from "@/db";

type Database = ReturnType<typeof getDatabase>;

export type CustomerSearchInput = { name?: string; phone?: string };
export type CustomerSearchCandidate = {
  id: number;
  firstName: string;
  lastName: string;
  phoneMasked: string;
  matchType: "phone" | "name";
};

export class CustomerSearchError extends Error {
  constructor(message: string) { super(message); this.name = "CustomerSearchError"; }
}

const marks = "\u0300\u0301\u0302\u0303\u0308\u0327";

function normalizedName(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function validateCustomerSearchInput(value: unknown): CustomerSearchInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CustomerSearchError("La búsqueda no es válida.");
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some(key => key !== "name" && key !== "phone")) throw new CustomerSearchError("La búsqueda contiene campos no permitidos.");

  let name: string | undefined;
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || body.name.trim().length > 100) throw new CustomerSearchError("El nombre no es válido.");
    name = body.name.trim().replace(/\s+/g, " ");
    if (name && (!/^[\p{L}\p{M}\p{N} .,'’\-]+$/u.test(name) || normalizedName(name).length < 2)) {
      throw new CustomerSearchError("El nombre debe contener al menos dos letras o números.");
    }
    if (!name) name = undefined;
  }

  let phone: string | undefined;
  if (body.phone !== undefined) {
    if (typeof body.phone !== "string" || body.phone.length > 40 || !/^[+\d\s().-]*$/.test(body.phone)) {
      throw new CustomerSearchError("El teléfono no es válido.");
    }
    const digits = body.phone.replace(/\D/g, "");
    if (digits && (digits.length < 7 || digits.length > 15)) throw new CustomerSearchError("El teléfono debe contener de 7 a 15 dígitos.");
    phone = digits || undefined;
  }

  if (!name && !phone) throw new CustomerSearchError("Escribe un nombre o teléfono para buscar.");
  return { ...(name ? { name } : {}), ...(phone ? { phone } : {}) };
}

function maskPhone(value: unknown): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits ? `•••• ${digits.slice(-4)}` : "Sin teléfono";
}

export async function searchCustomers(database: Database, input: CustomerSearchInput): Promise<CustomerSearchCandidate[]> {
  if (input.phone) {
    const result = await database.prepare(`SELECT id,first_name,last_name,phone,phone_additional
      FROM customers
      WHERE regexp_replace(phone, '[^0-9]', '', 'g')=$1 OR regexp_replace(phone_additional, '[^0-9]', '', 'g')=$1
      ORDER BY id
      LIMIT 5`).bind(input.phone).all();
    return result.results.map(row => ({
      id: Number(row.id), firstName: String(row.first_name ?? ""), lastName: String(row.last_name ?? ""),
      phoneMasked: maskPhone(row.phone === input.phone || String(row.phone ?? "").replace(/\D/g, "") === input.phone ? row.phone : row.phone_additional),
      matchType: "phone",
    }));
  }

  const query = normalizedName(input.name ?? "");
  const nameExpression = `regexp_replace(translate(normalize(lower(concat_ws(' ',first_name,last_name)), NFD), $1, ''), '[^a-z0-9]+', ' ', 'g')`;
  const result = await database.prepare(`SELECT id,first_name,last_name,phone,phone_additional,
      ${nameExpression} AS normalized_name
    FROM customers
    WHERE strpos(${nameExpression},$2)>0
    ORDER BY CASE WHEN ${nameExpression}=$2 THEN 0 WHEN strpos(${nameExpression},$2)=1 THEN 1 ELSE 2 END,id
    LIMIT 5`).bind(marks, query).all();
  return result.results.map(row => ({
    id: Number(row.id), firstName: String(row.first_name ?? ""), lastName: String(row.last_name ?? ""),
    phoneMasked: maskPhone(row.phone || row.phone_additional), matchType: "name",
  }));
}
